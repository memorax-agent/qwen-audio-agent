import unittest
from asr_turn_gate import TurnGate

class GateTests(unittest.TestCase):
    def test_late_first_final_during_second_speech(self):
        g=TurnGate();g.start('a');g.stop('a',1);g.start('b')
        g.complete('a','use checking');self.assertIsNone(g.take_ready())
        g.stop('b',2);self.assertIsNone(g.take_ready())
        g.complete('b','actually savings')
        self.assertEqual(g.take_ready()['text'],'use checking actually savings')
        self.assertIsNone(g.take_ready())

    def test_single_and_next_turn(self):
        g=TurnGate()
        for i in ['a','b']:
            g.start(i);g.stop(i,1);g.complete(i,i)
            self.assertEqual(g.take_ready()['text'],i)

    def test_out_of_order_three_finals(self):
        g=TurnGate()
        for i in ['a','b','c']:g.start(i);g.stop(i,1)
        for i in ['c','a']:g.complete(i,i);self.assertIsNone(g.take_ready())
        g.complete('b','b');self.assertEqual(g.take_ready()['text'],'a b c')

    def test_failure_cannot_release_old_command(self):
        g=TurnGate();g.start('a');g.stop('a',1);g.start('b');g.stop('b',2)
        g.complete('a','dangerous old command');g.complete('b','',failed=True)
        r=g.take_ready();self.assertTrue(r['failed']);self.assertEqual(r['text'],'')
        g.start('c');g.stop('c',3);g.complete('c','retry');self.assertEqual(g.take_ready()['text'],'retry')

    def test_empty_result_completes_without_hanging(self):
        g=TurnGate();g.start('a');g.stop('a',1);g.complete('a','')
        self.assertEqual(g.take_ready()['text'],'')

if __name__=='__main__':unittest.main()
