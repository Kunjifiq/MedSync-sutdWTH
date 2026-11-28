"""Run from the repo root:

    python -m extract.cli <image path>...

Prints one JSON object: {"<path>": {"items": [...]}} per image
(or {"error": "..."} for an image that failed). Exit code 1 if any failed.
"""

import base64
import json
import sys

from .extractor import extract_meds


def main(argv):
    if not argv or argv[0] in ("-h", "--help"):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    out = {}
    failed = False
    for path in argv:
        try:
            with open(path, "rb") as f:
                b64 = base64.b64encode(f.read()).decode("ascii")
            out[path] = {"items": extract_meds(b64)}
        except Exception as e:  # report per image, keep going
            failed = True
            out[path] = {"error": f"{type(e).__name__}: {e}"}
    print(json.dumps(out, indent=2, ensure_ascii=False))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
