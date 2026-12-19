"""Serve sequential queue narrations on a dedicated process, with a separate control pipe."""
import json
import os
import sys
import traceback
from pathlib import Path

from film_voice import record, master
from matthew import Matthew


def serve():
    previous = None
    with os.fdopen(3, 'w', buffering=1) as replies:
        for line in sys.stdin:
            try:
                folder = Path(json.loads(line))
                source = folder / 'script.json'
                script = json.loads(source.read_text())
                # Re-read the reference and isolate per-job timing and language settings.
                engine = Matthew(script.get('language', 'en'), direct=script.get('engine') in ('3d', 'neural'), speech=script.get('speech'))
                if previous and (previous.language, previous.digest, previous.generator) == (engine.language, engine.digest, engine.generator):
                    engine.model = previous.model
                    engine.guide = previous.guide
                    if engine.clock_version == previous.clock_version:
                        engine.clock = previous.clock
                previous = None
                record(source, folder, engine)
                master(folder, script.get("mastering", "standard"))
                previous = engine
                print('ok', file=replies)
            except Exception:
                traceback.print_exc()
                print('failed', file=replies)
                return


if __name__ == '__main__':
    serve()
