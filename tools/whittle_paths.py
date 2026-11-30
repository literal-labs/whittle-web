"""Where the Python tools look for the model, shared so they all agree.

Models: $WHITTLE_MODELS, or ~/models/whittle. The release model is
whittle-9b-WTG2_0.whittlebin, its name on Hugging Face; an older copy saved as
whittle-9b.whittlebin is still found. A tool's --model option still wins.
"""
import os
from pathlib import Path

RELEASE_MODEL_NAME = 'whittle-9b-WTG2_0.whittlebin'
EARLIER_MODEL_NAME = 'whittle-9b.whittlebin'


def models_dir():
    return Path(os.environ.get('WHITTLE_MODELS') or '~/models/whittle').expanduser()


def default_model():
    release, earlier = models_dir() / RELEASE_MODEL_NAME, models_dir() / EARLIER_MODEL_NAME
    return earlier if not release.exists() and earlier.exists() else release
