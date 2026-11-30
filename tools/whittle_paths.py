"""Where the Python tools look for the model, shared so they all agree.

Models: $WHITTLE_MODELS, or ~/models/whittle. A tool's --model option still wins.
"""
import os
from pathlib import Path

RELEASE_MODEL_NAME = 'whittle-9b.whittlebin'


def models_dir():
    return Path(os.environ.get('WHITTLE_MODELS') or '~/models/whittle').expanduser()


def default_model():
    return models_dir() / RELEASE_MODEL_NAME
