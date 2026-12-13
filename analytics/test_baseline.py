import unittest
from analytics.baseline import evaluate

class BaselineTests(unittest.TestCase):
    def test_constant(self):
        self.assertEqual(evaluate([2,2,2],2)["rmse"],0)
    def test_sequence(self):
        r=evaluate([1,2,4,7],2)
        self.assertEqual(r["predicted"],[2,4])
        self.assertEqual(r["mae"],2.5)
        self.assertAlmostEqual(r["rmse"],(6.5)**.5)
    def test_invalid(self):
        for data,n in [([1],1),([1,-1],1),([1,float("nan")],1),([1,2],0)]:
            with self.assertRaises(ValueError): evaluate(data,n)
