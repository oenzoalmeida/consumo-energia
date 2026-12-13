import unittest
from analytics.compare import compare

class CompareTests(unittest.TestCase):
    def test_constant(self):
        self.assertEqual(compare([3]*8,3)["moving_average"]["rmse"],0)
    def test_no_future_leakage(self):
        a=compare([1,2,3,4,5],2)
        b=compare([1,2,3,99,5],2)
        self.assertEqual(a["moving_average"]["predicted"][0],b["moving_average"]["predicted"][0])
    def test_window(self):
        with self.assertRaises(ValueError): compare([1,2,3],2,3)

    def test_seasonal_is_exact_on_repeated_cycle(self):
        out = compare([1, 4, 2, 1, 4, 2], 3, window=2, season=3)
        self.assertEqual(out["seasonal_naive"]["predicted"], [1, 4, 2])
        self.assertEqual(out["seasonal_naive"]["mae"], 0)
        self.assertGreater(out["persistence"]["mae"], 0)

    def test_rolling_releases_observation_only_after_target_day(self):
        a = compare([1, 2, 3, 4, 5, 6], 3, window=2, season=2)
        b = compare([1, 2, 3, 99, 5, 6], 3, window=2, season=2)
        for name in a:
            self.assertEqual(a[name]["predicted"][0], b[name]["predicted"][0])
            offset = 2 if name == "seasonal_naive" else 1
            self.assertNotEqual(a[name]["predicted"][offset], b[name]["predicted"][offset])

    def test_season_must_fit_initial_history(self):
        for season in (True, 1, 4):
            with self.subTest(season=season), self.assertRaises(ValueError):
                compare([1] * 7, 4, window=2, season=season)
