"""Synthetic timing events only. No engine, networking or media needed."""
import unittest

from startup_timings import analyze, summarize

LOG = """\
400 metadata-2
1000 source-chosen
1100 metadata-1
1200 stream-ready-2
1201 file t=9 candidate=2 offset=0 size=10000 piece_size=1000 first=0 last=9
1220 video-load
1250 range r=1 t=9 method=HEAD start=0
1270 range r=2 t=4 method=GET start=0
1280 first-byte r=2 byte=0 wait_ms=10
1300 range r=3 t=9 method=GET start=0
2500 first-byte r=3 byte=0 wait_ms=1200
2550 range r=4 t=9 method=GET start=9950
2900 read-resumed r=3 byte=1000 wait_ms=300
2800 first-byte r=4 byte=9950 wait_ms=250
2900 probe ready=true
3000 first-frame
3100 read-resumed r=3 byte=2000 wait_ms=150
9000 read-resumed r=3 byte=3000 wait_ms=4000
""".splitlines()


class StartupTest(unittest.TestCase):
    def test_selected_stream_and_elapsed_stages(self):
        run = analyze(LOG)
        self.assertEqual(run['metadata_relative_ms'], -600)
        self.assertEqual(run['frame_ms'], 2000)
        self.assertEqual(sum(run['stages_ms'].values()), run['frame_ms'])
        self.assertEqual(run['stages_ms']['head_request_to_first_byte'], 1200)
        self.assertEqual(run['ready_to_frame_ms'], 100)

    def test_overlapping_reads_and_late_completions_are_clipped(self):
        run = analyze(LOG)
        # 2550..2900 plus 2950..3000. The overlapping tail wait is inside.
        self.assertEqual(run['post_head_reads_ms'], 400)
        self.assertEqual(run['longest_tail_request_wait_ms'], 250)

    def test_unwarmed_source_uses_plain_marks(self):
        lines = [line.replace('candidate=2', 'candidate=0').replace('-2', '') for line in LOG]
        self.assertEqual(analyze(lines)['metadata_relative_ms'], -600)

    def test_peer_sample_precedes_byte_zero_and_belongs_to_the_selected_stream(self):
        rows = LOG + [
            '2000 swarm t=9 total=256 rescues=1 useful=2',
            '2250 swarm t=4 total=999',
            '2510 swarm t=9 total=4096 rescues=2',
        ]
        self.assertEqual(analyze(rows)['last_sample_before_byte_zero'],
                         {'age_ms': 500, 'total': 256, 'rescues': 1, 'useful': 2})
        self.assertIsNone(analyze(LOG)['last_sample_before_byte_zero'])

    def test_incomplete_capture_cannot_improve_the_result(self):
        partial = analyze(LOG[:10])
        self.assertIsNone(partial['frame_ms'])
        result = summarize([analyze(LOG), partial])
        self.assertEqual(result['incomplete'], 1)
        self.assertIsNone(result['median_ms'])
        self.assertIsNone(result['meets_target'])

    def test_ambiguous_or_missing_stamps(self):
        for bad in [LOG + LOG, LOG[2:], [row for row in LOG if 'video-load' not in row]]:
            with self.assertRaises(ValueError):
                analyze(bad)

    def test_target_requires_both_bounds(self):
        def meets(*frames):
            return summarize([{'frame_ms': frame} for frame in frames])['meets_target']
        self.assertTrue(meets(3000, 8000, 15000))
        self.assertFalse(meets(3000, 8000, 15001))
        self.assertFalse(meets(3000, 8001, 15000))


if __name__ == '__main__':
    unittest.main()
