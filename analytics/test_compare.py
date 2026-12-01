import unittest
from compare import compare

class CompareTests(unittest.TestCase):
    def test_constant(self):
        self.assertEqual(compare([3]*8,3)["moving_average"]["rmse"],0)
    def test_no_future_leakage(self):
        a=compare([1,2,3,4,5],2)
        b=compare([1,2,3,99,5],2)
        self.assertEqual(a["moving_average"]["predicted"][0],b["moving_average"]["predicted"][0])
    def test_window(self):
        with self.assertRaises(ValueError): compare([1,2,3],2,3)
