"""Compare offline pairs of top-source logs, three titles per round.

Pass baseline then trial for each title, even when the trial ran first.
Keep the same title order across rounds. Logs omit titles and engine flags,
so the operator must record those separately at capture time.
"""

import argparse
import json
from pathlib import Path
from statistics import median

from startup_timings import analyze, parse, summarize


def compare(pairs):
    if not pairs or len(pairs) % 3:
        raise ValueError('Expected three pairs per round')
    seen = set()
    sources = {}
    rows = []
    for index, pair in enumerate(pairs):
        slot = index % 3 + 1
        runs = []
        for lines in pair:
            events = sorted(parse(lines), key=lambda row: row[0])
            run = analyze(lines)
            if run['frame_ms'] is None:
                raise ValueError(f'Pair {index + 1} has no first frame')
            if run['candidate'] != 1:
                raise ValueError(f'Pair {index + 1} requires the first ranked source')
            # Reject a second copy even if it includes more post-frame samples.
            frame = next(ms for ms, name, _ in events if name == 'source-chosen') + run['frame_ms']
            trace = tuple((ms, name, tuple(sorted(args.items())))
                          for ms, name, args in events if ms <= frame)
            if trace in seen:
                raise ValueError(f'Reused recording in pair {index + 1}')
            seen.add(trace)
            identity = (run['file_bytes'], run['piece_bytes'], run['file_offset'])
            if sources.setdefault(slot, identity) != identity:
                raise ValueError(f'Source changed in pair {index + 1}')
            runs.append(run)
        baseline, trial = runs
        rows.append({
            'round': index // 3 + 1, 'slot': slot, 'baseline': baseline, 'trial': trial,
            'frame_delta_ms': trial['frame_ms'] - baseline['frame_ms'],
            'stage_deltas_ms': {stage: trial['stages_ms'][stage] - duration
                                for stage, duration in baseline['stages_ms'].items()},
        })
    if len(set(sources.values())) != 3:
        raise ValueError('Expected three distinct source files')

    def summary(side):
        stats = summarize([row[side] for row in rows])
        del stats['runs']
        return stats

    return {'baseline': summary('baseline'), 'trial': summary('trial'),
            'median_paired_delta_ms': median(row['frame_delta_ms'] for row in rows),
            'pairs': rows}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pair', nargs=2, type=Path, action='append', required=True,
                        metavar=('BASELINE', 'TRIAL'))
    args = parser.parse_args()
    try:
        result = compare([[path.read_text(encoding='utf-8-sig').splitlines() for path in pair]
                          for pair in args.pair])
    except (OSError, KeyError, ValueError) as exc:
        parser.error(str(exc) if type(exc) is ValueError else 'Invalid recording')
    print(json.dumps(result, indent=2))
