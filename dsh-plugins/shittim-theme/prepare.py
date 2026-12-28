"""Prepare a local theme bundle, or extract sprites offline from two supplied sheets."""

import argparse
from hashlib import sha256
from http.client import HTTPException
from io import BytesIO
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlopen

try:
    from PIL import Image
    from PIL.Image import Transpose
except ImportError as error:
    sys.exit(f'Shittim theme requires Pillow >= 9.1. See README.md for setup. ({error})')


ROOT = Path(__file__).resolve().parent
ASSETS = 'https://raw.githubusercontent.com/sf-yuzifu/astro-theme-AronaNote/a56d67e9b086028e4b78adc381357eabd350558b/public/spine_assets'

# Named atlas regions, in order: normal, happy, love, suprise, depressed_00, angry.
# Arona's rotated rectangles have transposed dimensions on the sheet.
ARONA = {
    'normal': (1732, 1218, 212, 130, False),
    'happy': (1686, 1458, 212, 130, True),
    'love': (1747, 661, 178, 181, False),
    'surprise': (1737, 1799, 246, 160, True),
    'sad': (1574, 1780, 265, 161, True),
    'angry': (1486, 1457, 274, 198, True),
}
PLANA = {
    'normal': (1173, 303, 124, 67, False),
    'happy': (1484, 349, 124, 67, False),
    'love': (2, 400, 105, 98, False),
    'surprise': (1913, 67, 132, 72, False),
    'sad': (1338, 323, 173, 97, False),
    'angry': (1162, 149, 163, 107, False),
}


def separate(sprite):
    """Remove neighbouring polygon-packed sprites, not detached parts of a halo."""
    w, h = sprite.size
    pixels = sprite.load()
    stack = [(x, y) for x in range(w) for y in (0, h-1)]
    stack.extend((x, y) for y in range(h) for x in (0, w-1))
    while stack:
        x, y = stack.pop()
        if pixels[x, y][3] <= 24:
            continue
        pixels[x, y] = (0, 0, 0, 0)
        for nx in range(max(0, x-1), min(x+2, w)):
            for ny in range(max(0, y-1), min(y+2, h)):
                if pixels[nx, ny][3] > 24:
                    stack.append((nx, ny))
    sprite.putalpha(sprite.getchannel('A').point(lambda a: 0 if a <= 24 else a))


def load_sheet(source, asset, checksum, download):
    path = source / Path(asset).name
    raw = path.read_bytes() if path.is_file() else None
    if raw is not None and sha256(raw).hexdigest() == checksum:
        print(f'Using verified {path.name}')
    elif download:
        print(f'Downloading {path.name}', flush=True)
        try:
            with urlopen(f'{ASSETS}/{asset}', timeout=30) as response:
                raw = response.read()
        except (OSError, HTTPException) as error:
            raise RuntimeError(f'Cannot download {path.name}: {error}. See README.md for offline setup.') from error
        if sha256(raw).hexdigest() != checksum:
            raise ValueError(f'Downloaded {path.name} failed SHA-256 verification')
        path.write_bytes(raw)
    else:
        raise ValueError(f'{path} is missing or does not match the documented atlas revision')
    return Image.open(BytesIO(raw)).convert('RGBA')


def save_sprite(sprite, path):
    # Remove RGB bleed from fully transparent texels before saving a standalone PNG.
    sprite.paste((0, 0, 0, 0), (0, 0, *sprite.size), sprite.getchannel('A').point(lambda a: 255 if not a else 0))
    box = sprite.getbbox()
    if not box:
        raise ValueError(f'Empty sprite: {path.name}')
    sprite.crop(box).save(path, optimize=True)


def extract_whale(sheet, output):
    # R_Acc_Pattern_01 in arona_spr.atlas. The whale touches all four edges.
    sprite = sheet.crop((1082, 941, 1082 + 99, 941 + 101))
    # Only the neighboring sprite occupies the lower-left corner of this packed rectangle.
    sprite.paste((0, 0, 0, 0), (0, 91, 24, 101))
    save_sprite(sprite, output / 'whale.png')


def extract_halos(sheet, output, scheme, bounds):
    for mood, (x, y, w, h, rotated) in bounds.items():
        width, height = (h, w) if rotated else (w, h)
        sprite = sheet.crop((x, y, x + width, y + height))
        if rotated:
            sprite = sprite.transpose(Transpose.ROTATE_270)
        if scheme == 'dark':
            separate(sprite)
        save_sprite(sprite, output / f'{scheme}-{mood}.png')


def extract(source, output, download=False):
    arona = load_sheet(source, 'arona/arona_spr.png', '4245264c6604f9a1602d0e88024934fdc601280a394fb483562a8119d508dd1e', download)
    plana = load_sheet(source, 'plana/NP0035_spr.png', '25e2981c2f38ccaf6783feeee7da338d25ff2e8cbefa9b9007f8a4849aae3271', download)
    output.mkdir(exist_ok=True)
    extract_whale(arona, output)
    extract_halos(arona, output, 'light', ARONA)
    extract_halos(plana, output, 'dark', PLANA)


def setup():
    node = shutil.which('node')
    if not node:
        raise RuntimeError('Node.js not found. Use the DSH desktop runtime or install Node.js.')
    output = ROOT / '.local'
    source = output / 'source'
    source.mkdir(parents=True, exist_ok=True)
    # Keep the current bundle intact if a download, extraction or syntax check fails.
    with TemporaryDirectory(dir=output, prefix='build-') as temp:
        stage = Path(temp)
        sprites = stage / '.local'
        extract(source, sprites, download=True)
        print('Building and checking the theme...', flush=True)
        subprocess.run([node, 'build.js', stage], cwd=ROOT, check=True)
        client = stage / 'client.local.js'
        for script in ('index.js', 'client.js', 'halo.js', 'build.js', client):
            subprocess.run([node, '--check', script], cwd=ROOT, check=True)
        for sprite in sprites.glob('*.png'):
            sprite.replace(output / sprite.name)
        client.replace(ROOT / client.name)
    print(f'DSH plugin ready: {ROOT}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--setup', action='store_true', help='download, extract, build and verify the plugin')
    mode.add_argument('source', type=Path, nargs='?', help='extract only from this local directory')
    args = parser.parse_args()
    try:
        if args.setup:
            setup()
        else:
            extract(args.source, ROOT / '.local')
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(f'Shittim theme: {error}')
