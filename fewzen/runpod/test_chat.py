"""Offline checks for the two queue models."""

import unittest
from unittest.mock import Mock
from deepseek import fit_prompt, reasoning_completion, REASON


class ChatTests(unittest.TestCase):
    def test_fit(self):
        messages = [
            dict(role="system", content="keep the rules"),
            dict(role="user", content="old task" * 200),
            dict(role="assistant", content="old answer"),
            dict(role="user", content="current request"),
            dict(role="assistant", content="call"),
            dict(
                role="user",
                content="<tool_response>" + "data" * 500 + "</tool_response>",
            ),
        ]
        fitted = fit_prompt(messages, len, 1000)
        self.assertIn("keep the rules", fitted[0]["content"])
        self.assertEqual(fitted[1], messages[3])
        self.assertIn("output shortened", fitted[-1]["content"])
        self.assertEqual(fitted[-2], messages[4])
        self.assertEqual(fit_prompt(messages, len, 9000), messages)
        with self.assertRaises(ValueError):
            fit_prompt(messages, len, 20)

    def test_thinking(self):
        for stream in (False, True):
            model = Mock()
            model.create_completion.return_value = {
                "choices": [{"text": "private</think>hello", "finish_reason": "stop"}]
            }
            response = reasoning_completion(
                model,
                dict(messages=[{"role": "user", "content": "hello"}], stream=stream),
            )
            self.assertNotIn("private", str(response))
            self.assertEqual(response["model"], REASON)
            self.assertEqual(
                response["choices"][0]["delta" if stream else "message"]["content"],
                "hello",
            )
            self.assertIn(b"<think>", model.tokenize.call_args.args[0])
        for text in ("private", "private</think>", "private</think><think>more"):
            model.create_completion.return_value = {
                "choices": [{"text": text, "finish_reason": "stop"}]
            }
            result = reasoning_completion(model, dict(messages=[]))
            self.assertIn("error", result)
            self.assertNotIn("private", str(result))


if __name__ == "__main__":
    unittest.main()
