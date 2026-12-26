"""Probe one 7000 field at a time using Modbus Poll's offline COM document."""
import argparse
import json
import os
import struct
import subprocess
import tempfile
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
LAB = Path(os.environ.get('MODBUS_WINE_LAB', ROOT / 'WineLab')).expanduser().resolve()
# Synthetic FC03, 30 registers, 6 columns x 10 rows, one three-character label.
CELL = 524
CACHE = CELL + 56 * 30 + 6
WINDOW = CACHE + 60
TRAILER = WINDOW + 80 + 4 * (6 + 10)
STRING = TRAILER + 52


def baseline(count=30, rows=10):
    code = """
    const {encode} = require('./src/main/mbp');
    const {modbus} = require('./src/main/settings').DEFAULTS;
    const [count,perColumn] = process.argv.slice(1).map(Number);
    process.stdout.write(encode({modbus:{...modbus,count,perColumn},names:{0:'Lab'}}));
    """
    data = subprocess.check_output(['node', '-e', code, str(count), str(rows)], cwd=ROOT)
    window = CELL + 58 * count + 6
    cols = 2 * ((count + rows - 1) // rows)
    if (len(data) != window + 140 + 4 * (cols + rows) or data[-8:] != bytes.fromhex('fffeff0000000000')
            or struct.unpack_from('<II', data, window + 72) != (cols, rows)
            or struct.unpack_from('<I', data)[0] != 7000):
        raise ValueError('Unexpected baseline layout')
    return data


def experiments(folder_name):
    src = baseline()
    yield 'base', None, 0, b'', src

    def change(label, at, value, fmt='I', ref='base', data=src):
        raw = struct.pack('<' + fmt, value)
        return label, ref, at, data[at:at+len(raw)], data[:at] + raw + data[at+len(raw):]

    for at, value in [(4, 144), (8, 4), (12, 37), (20, 1), (24, 2)]:
        yield change(f'H{at}', at, value)
    for at in range(0, 24, 4):
        yield change(f'cell{at}', CELL + at, 0x563412)
    for at, value in [(24, -17.25), (32, 1234.5)]:
        yield change(f'cell{at}', CELL + at, value, 'd')
    for at in (40, 44):
        for rule in range(1, 7):
            yield change(f'cell{at}-{rule}', CELL + at, rule)
    yield change('cached', CACHE, 0x1234, 'H')
    for at, value in [(0, 765), (4, 17), (8, 0), (12, 1), (16, 1),
                      (24, 0), (28, 1), (32, 33), (36, 222), (40, 21), (44, 31),
                      (48, 33), (52, 91), (56, 1444), (60, 720), (64, 1), (68, 1),
                      (80, 1330), (84, 1540), (104, 320)]:
        yield change(f'W{at}', WINDOW+at, value)
    for at in range(0, 48, 4):
        old = struct.unpack_from('<I', src, TRAILER+at)[0]
        yield change(f'T{at}', TRAILER+at, 2 if old else 1)
    # AutoStart with an empty path can bring up a file dialog.
    text = f'C:\\lab\\{folder_name}\\sample.txt'
    log = src[:STRING+3] + bytes([len(text)]) + text.encode('utf-16le') + src[-4:]
    yield 'string', 'base', STRING, src[STRING:STRING+4], log
    yield change('T48', TRAILER+48, 1, 'I', 'string', log)
    yield change('end', STRING+4, 1)
    yield change('dpi120', 4, 120)
    yield change('dpi192', 4, 192)
    yield change('addr2', TRAILER+8, 2)
    yield change('flags1', WINDOW+24, 1)
    yield change('flags3', WINDOW+24, 3)
    yield change('row2', WINDOW+108, 400)
    yield change('rowLast', WINDOW+140, 400)

    # Small, non-maximized window to permit scrolling in both directions.
    small = bytearray(src)
    for at, val in [(24, 1), (28, 1), (56, 261), (60, 210)]:
        struct.pack_into('<I', small, WINDOW + at, val)
    struct.pack_into('<II', small, TRAILER+12, 8, 5)
    yield 'small', None, 0, b'', small
    for at in (0, 4):
        for size in (2, 50, 100):
            yield change(f'scroll{at}-{size}', TRAILER+at, size, 'I', 'small', small)
    for at, value in [(32, 33), (36, 222), (40, 21), (44, 31)]:
        yield change(f'normal{at}', WINDOW+at, value, 'I', 'small', small)

    # A large grid and a far-away focus cell help distinguish clamping from ignored scroll offsets.
    for rows, focus in [(100, (90, 1)), (10, (2, 21))]:
        label = f'grid{rows}'
        grid = bytearray(baseline(120, rows))
        grid_window = CELL + 58 * 120 + 6
        for at, val in [(28, 1), (56, 340), (60, 310)]:
            struct.pack_into('<I', grid, grid_window + at, val)
        struct.pack_into('<II', grid, len(grid) - 48, *focus)
        yield label, None, 0, b'', grid
        for at in (0, 4):
            yield change(f'{label}-T{at}', len(grid)-60+at, 500, 'I', label, grid)

    # Same non-symmetric cached words, one logical field per comparison.
    numbers = bytearray(src)
    struct.pack_into('<4H', numbers, CACHE, 0xc123, 0x4042, 0x4441, 0x4340)
    yield 'numbers', None, 0, b'', numbers
    for code in range(29):
        if code in (1, 16):
            continue
        width = 1 if code < 4 else 4 if code in (6, 7, 12, 13) or code >= 21 else 2
        raw = struct.pack('<' + 'I'*width, code, *([16]*(width-1)))
        yield change(f'format{code}', 24, raw, f'{len(raw)}s', 'numbers', numbers)

    # One LOGFONTW with a family name and room for a terminator.
    font_at = CELL + 48 + 10 + 4
    font = struct.pack('<5i8B64s', -12, 0, 0, 0, 400, 0, 0, 0, 1, 3, 2, 1, 34, 'Arial'.encode('utf-16le'))
    with_font = src[:font_at-4] + b'\xaa'*4 + font + src[font_at:]
    yield 'font', 'base', font_at-4, src[font_at-4:font_at], with_font
    for at, val in [(0, -17), (4, 5), (8, 100), (12, 200), (16, 700), (20, 1), (21, 1), (22, 1),
                    (23, 0), (24, 4), (25, 1), (26, 2), (27, 18), (28, 'Tahoma'.encode('utf-16le'))]:
        fmt = 'i' if at < 20 else 'B' if at < 28 else '64s'
        yield change(f'font{at}', font_at+at, val, fmt, 'font', with_font)
    yield 'control', 'base', 0, b'', src


def prepare(folder):
    cases = []
    blobs = {}
    for label, ref, at, old, data in experiments(folder.name):
        if struct.unpack_from('<I', data, 8)[0] not in (3, 4):
            raise ValueError('Only FC03/04 allowed')
        width = len(old) + (len(data) - len(blobs[ref]) if ref else 0)
        if ref and (blobs[ref][:at+len(old)] != data[:at] + old or blobs[ref][at+len(old):] != data[at+width:]):
            raise ValueError('More than one changed region')
        blobs[label] = data
        (folder / (label+'.mbp')).write_bytes(data)
        cases.append(dict(label=label, ref=ref, offset=at, old=old.hex(), new=data[at:at+width].hex()))
    (folder / 'cases.json').write_text(json.dumps(cases, indent=2))
    batch = r"""
var dir = 'C:\\lab\\FOLDER\\';
var labels = LABELS;
var app = WScript.CreateObject('Mbpoll.Application');
for(var i=0; i<labels.length; i++){
    var d = WScript.CreateObject('Mbpoll.Document');
    var name=labels[i];
    WScript.Echo(name);
    if(!d.Open(dir+name+'.mbp')) WScript.Quit(2);
    if(d.GetTxCount()!==0) WScript.Quit(3);
    if(!d.Save(dir+name+'.xml')) WScript.Quit(4);
    d=null;
}
"""
    labels = json.dumps([c['label'] for c in cases])
    (folder / 'batch.js').write_text(batch.replace('FOLDER', folder.name).replace('LABELS', labels))


def flatten(root):
    result = {}

    def walk(elem, path):
        for key, value in elem.attrib.items():
            result[path+'/@'+key] = value
        if not len(elem) and elem.text is not None:
            result[path] = elem.text
        counts = {}
        for child in elem:
            idx = counts.get(child.tag, 0)
            counts[child.tag] = idx + 1
            suffix = f'[{idx}]' if child.tag in ('F','B','RH','CW','Cell') else ''
            walk(child, path + '/' + child.tag + suffix)
    walk(root, '')
    return result


def compare(folder):
    cases = json.loads((folder/'cases.json').read_text())
    values = {}
    lines = []
    for c in cases:
        name, ref = c['label'], c['ref']
        root = ET.parse(folder / (name + '.xml')).getroot()
        if root.tag != 'ModbusPoll' or root.find('Data/Formats/F') is None:
            raise ValueError(f'{name}: unexpected native output')
        current = flatten(root)
        values[name] = current
        if not ref:
            continue
        prev = values[ref]
        diff = {key:[prev.get(key),current.get(key)] for key in sorted(prev.keys()|current.keys())
                if prev.get(key)!=current.get(key)}
        c['diff'] = diff
        summary = ', '.join(f'{k} {a}→{b}' for k,(a,b) in diff.items()) or '—'
        lines.append(f"{name} {c['old']}→{c['new']}  {summary}")
    (folder/'diff.json').write_text(json.dumps(cases, ensure_ascii=False, indent=2))
    (folder/'diff.txt').write_text('\n'.join(lines)+'\n')
    print('\n'.join(lines))
    print(f"{len(cases)} files, {sum(bool(c.get('diff')) for c in cases)} changed outputs")
    fmt = {}
    for code in range(29):
        if code == 16:
            continue
        case = values['numbers' if code == 1 else f'format{code}']
        if case['/Data/Formats/F[0]/@f'] != str(code):
            raise ValueError(f'Native reader changed format {code}')
        fmt[code] = case['/Data/Formats/F[0]/@v']
    version = '.'.join(values['base']['/Version/@'+k] for k in ('major', 'minor', 'patch', 'build'))
    words = struct.unpack_from('<4H', (folder/'numbers.mbp').read_bytes(), CACHE)
    report = dict(version=version, words=words, values=fmt)
    (folder/'formats.json').write_text(json.dumps(report, indent=2) + '\n')
    if values['base'] != values['control']:
        raise ValueError('Baseline changed during experiment')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--compare', type=Path, help='Compare previously saved XML without Wine')
    args = parser.parse_args()
    if args.compare:
        compare(args.compare)
    else:
        prefix = LAB / 'prefix'
        wine_bin = LAB / 'Wine Stable.app/Contents/Resources/wine/bin'
        if not (wine_bin / 'wine').is_file() or not (prefix / 'system.reg').is_file():
            parser.error('WineLab is not initialized. See docs/mbp-7000.md')
        env = dict(os.environ, WINEPREFIX=str(prefix), HOME=str(LAB/'home'),
                   PATH=str(wine_bin) + os.pathsep + os.environ['PATH'],
                   WINEDLLOVERRIDES='winemenubuilder.exe=d', WINEDEBUG='-all',
                   MVK_CONFIG_LOG_LEVEL='0', LC_ALL='en_US.UTF-8')
        lab = prefix / 'drive_c/lab'
        lab.mkdir(exist_ok=True)
        folder = Path(tempfile.mkdtemp(prefix='diff-', dir=lab))
        print(folder, flush=True)
        prepare(folder)
        script = rf'C:\lab\{folder.name}\batch.js'
        subprocess.run([wine_bin/'wine', 'cscript.exe', script], cwd=LAB, env=env, check=True, timeout=240)
        subprocess.run([wine_bin/'wineserver', '-w'], cwd=LAB, env=env, check=True, timeout=30)
        compare(folder)
