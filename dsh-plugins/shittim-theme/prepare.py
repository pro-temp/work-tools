"""Extract the whale and halo sprites from local AronaNote sheets. See README for revision."""

from hashlib import sha256
from io import BytesIO
from pathlib import Path
import sys

from PIL import Image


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


def load_sheet(source, filename, checksum):
    raw = (source / filename).read_bytes()
    if sha256(raw).hexdigest() != checksum:
        raise ValueError(f'{filename} does not match the documented atlas revision')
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
            sprite = sprite.transpose(Image.Transpose.ROTATE_270)
        if scheme == 'dark':
            separate(sprite)
        save_sprite(sprite, output / f'{scheme}-{mood}.png')


if __name__ == '__main__':
    source = Path(sys.argv[1])
    output = Path(__file__).parent / '.local'
    output.mkdir(exist_ok=True)
    arona = load_sheet(source, 'arona_spr.png', '4245264c6604f9a1602d0e88024934fdc601280a394fb483562a8119d508dd1e')
    plana = load_sheet(source, 'NP0035_spr.png', '25e2981c2f38ccaf6783feeee7da338d25ff2e8cbefa9b9007f8a4849aae3271')
    extract_whale(arona, output)
    extract_halos(arona, output, 'light', ARONA)
    extract_halos(plana, output, 'dark', PLANA)
