"""Measure one source selection per saved Tandem timing log, without a network."""

import argparse
import json
from pathlib import Path
from statistics import median


def parse(lines):
    for line in lines:
        fields = line.split()
        if len(fields) >= 2 and fields[0].isdecimal():
            yield (int(fields[0]), fields[1],
                   dict(part.split('=', 1) for part in fields[2:] if '=' in part))


def analyze(lines):
    # Concurrent producers can append a little out of timestamp order.
    events = sorted(parse(lines), key=lambda row: row[0])
    clicks = [ms for ms, name, _ in events if name == 'source-chosen']
    if len(clicks) != 1:
        raise ValueError('Expected exactly one source selection per log')
    start = clicks[0]
    frame = next((ms for ms, name, _ in events if ms >= start and name == 'first-frame'), None)
    if frame is None:
        return {'frame_ms': None, 'observed_ms': events[-1][0] - start}

    window = [row for row in events if start <= row[0] <= frame]
    files = [args for _, name, args in window if name == 'file']
    if len(files) != 1:
        raise ValueError('Expected one selected stream before the first frame')
    file = files[0]
    candidate = int(file['candidate'])
    suffix = f'-{candidate}' if candidate else ''

    def stamp(mark):
        return next((ms for ms, name, _ in window if name == mark), None)

    metadata = next((ms for ms, name, _ in reversed(events)
                     if ms <= frame and name == 'metadata' + suffix), None)
    stream = stamp('stream-ready' + suffix)
    video = stamp('video-load')
    requests = {args['r']: (ms, int(args['start'])) for ms, name, args in window
                if name == 'range' and args['t'] == file['t'] and args['method'] == 'GET'}
    head = next((ms for ms, offset in requests.values() if offset == 0), None)
    first = next((ms for ms, name, args in window if name == 'first-byte' and
                  args['r'] in requests and int(args['byte']) == 0), None)
    boundaries = [start, stream, video, head, first, frame]
    if None in boundaries or boundaries != sorted(boundaries):
        raise ValueError('Missing or inconsistent playback milestones')

    # Collect the union of observed slow reads. Some requests overlap, and
    # a read that resumed after the frame may have started before it.
    intervals = []
    tail = 0
    for ms, name, args in events:
        if name not in ('first-byte', 'read-resumed') or args['r'] not in requests:
            continue
        opened, offset = requests[args['r']]
        begin = max(first, opened, ms - int(args['wait_ms']))
        end = min(frame, ms)
        if end > begin:
            intervals.append((begin, end))
            if name == 'first-byte' and offset >= int(file['size']) - int(file['piece_size']):
                tail = max(tail, end - begin)
    read_ms = 0
    until = first
    for begin, end in sorted(intervals):
        read_ms += max(0, end - max(begin, until))
        until = max(until, end)

    # Keep the sample age explicit. A snapshot after byte zero can include a
    # burst of payload which was unavailable while waiting for the first read.
    before_head = None
    for ms, name, args in reversed(window):
        if name == 'swarm' and args.get('t') == file['t'] and ms <= first:
            fields = ('total', 'connected', 'unchoked', 'useful', 'outstanding', 'steals', 'timeouts', 'rescues')
            before_head = {key: int(args[key]) for key in fields if key in args}
            before_head['age_ms'] = first - ms
            break
    ready = next((ms for ms, name, args in window if name == 'probe' and args.get('ready') == 'true'), None)
    return {
        'candidate': candidate, 'piece_bytes': int(file['piece_size']), 'file_bytes': int(file['size']),
        'file_offset': int(file['offset']),
        'metadata_relative_ms': None if metadata is None else metadata - start,
        'frame_ms': frame - start,
        'stages_ms': {
            'selection_to_stream': stream - start,
            'stream_to_video_load': video - stream,
            'video_load_to_head_request': head - video,
            'head_request_to_first_byte': first - head,
            'first_byte_to_frame': frame - first,
        },
        # Overlays on the stages above, never added to the total.
        'last_sample_before_byte_zero': before_head,
        'post_head_reads_ms': read_ms,
        'longest_tail_request_wait_ms': tail,
        'ready_to_frame_ms': None if ready is None else frame - ready,
    }


def summarize(runs):
    frames = [run['frame_ms'] for run in runs if run['frame_ms'] is not None]
    complete = bool(frames) and len(frames) == len(runs)
    return {
        'runs': runs, 'incomplete': len(runs) - len(frames),
        'median_ms': median(frames) if complete else None,
        'worst_ms': max(frames) if complete else None,
        'meets_target': (median(frames) <= 8000 and max(frames) <= 15000) if complete else None,
    }


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('log', type=Path, nargs='+', help='one timing log per run, in comparison order')
    args = parser.parse_args()
    runs = []
    for index, path in enumerate(args.log, 1):
        try:
            with path.open(encoding='utf-8-sig') as source:
                runs.append(analyze(source))
        except (ValueError, KeyError, OSError) as exc:
            parser.error(f'Cannot analyze input {index}: {type(exc).__name__}')
    print(json.dumps(summarize(runs), indent=2))
