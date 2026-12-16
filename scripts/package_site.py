#!/usr/bin/env python3
"""Package the site and user-approved public defaults; exclude all private files."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
FILES = ('index.html', 'style.css', 'app.js', 'commute.mjs', 'refresh.mjs', 'provider.mjs', 'redundancy.mjs', 'config.default.json')


def package():
    output = ROOT / 'dist/mybus-pages.zip'
    output.parent.mkdir(exist_ok=True)
    with ZipFile(output, 'w', compression=ZIP_DEFLATED) as archive:
        for name in FILES:
            source = ROOT / 'public' / name
            if not source.is_file():
                raise FileNotFoundError(name)
            archive.write(source, name)
        archive.writestr('.nojekyll', '')
    with ZipFile(output) as archive:
        assert set(archive.namelist()) == set(FILES) | {'.nojekyll'}
        assert archive.testzip() is None
    return output


if __name__ == '__main__':
    print(package())
