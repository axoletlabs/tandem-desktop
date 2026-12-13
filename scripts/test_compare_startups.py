"""Paired offline playback measurements."""
import unittest

from compare_startups import compare


def log(size, elapsed):
    return f"""0 process
100 metadata-1
200 source-chosen
300 stream-ready-1
300 file t=0 candidate=1 offset=0 size={size} piece_size=500
400 video-load
500 range r=1 t=0 method=GET start=0
600 swarm t=0 rescues=1
700 first-byte r=1 byte=0 wait_ms=200
800 swarm t=0 rescues=2
{elapsed + 200} first-frame""".splitlines()


class CompareTest(unittest.TestCase):
    def setUp(self):
        self.pairs = [[log(i, a), log(i, b)] for i, a, b in
                      [(10000, 8100, 8000), (20000, 6100, 5000), (30000, 15001, 15000)]]

    def test_paired_deltas_and_target(self):
        result = compare(self.pairs)
        self.assertFalse(result['baseline']['meets_target'])
        self.assertTrue(result['trial']['meets_target'])
        self.assertEqual(result['median_paired_delta_ms'], -100)
        row = result['pairs'][1]
        self.assertEqual(sum(row['stage_deltas_ms'].values()), -1100)
        self.assertEqual(row['trial']['metadata_relative_ms'], -100)
        self.assertEqual(row['trial']['last_sample_before_byte_zero']['rescues'], 1)

    def test_no_inferred_rescues(self):
        self.pairs[0][1][7] = '600 swarm t=0 total=200'
        row = compare(self.pairs)['pairs'][0]
        self.assertNotIn('rescues', row['trial']['last_sample_before_byte_zero'])

    def test_incomplete_or_reused_runs_cannot_pass(self):
        for bad in [self.pairs[:2], self.pairs * 2,
                    [[log(10000, 8100), log(10000, 8100) + ['9200 probe']]] + self.pairs[1:],
                    [[log(10000, 8100), log(10000, 8000)[:-1]]] + self.pairs[1:]]:
            with self.assertRaises(ValueError):
                compare(bad)

    def test_file_rank_piece_size_and_offset_must_match(self):
        for field in ['candidate=1', 'piece_size=500', 'size=10000', 'offset=0']:
            with self.subTest(field=field), self.assertRaises(ValueError):
                changed = [line.replace(field, field + '1') for line in log(10000, 8000)]
                compare([[log(10000, 8100), changed]] + self.pairs[1:])

    def test_repeated_rounds_keep_slots_and_include_slow_runs(self):
        repeat = [[log(i, 6000), log(i, 20000)] for i in [10000, 20000, 30000]]
        self.assertFalse(compare(self.pairs + repeat)['trial']['meets_target'])
        with self.assertRaises(ValueError):
            compare(self.pairs + repeat[::-1])
        with self.assertRaises(ValueError):
            compare(self.pairs[:2] + [repeat[0]])
