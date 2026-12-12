#!/usr/bin/env python3
"""Verify the three relay files, then atomically promote a Windows release."""
import argparse
import base64
import fcntl
import hashlib
import json
import os
import re
import tempfile
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

ROOT = Path('/srv/tandem-desktop')
CONFIG = Path(__file__).resolve().parents[1] / 'src-tauri/tauri.conf.json'
VERSION = r'(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}'


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def decode(value):
    return base64.b64decode(value, validate=True)


def verify(public_key, signature, installer, version):
    """Tauri encodes the whole minisign envelope in base64."""
    _, key_line = decode(public_key).splitlines()
    key = decode(key_line)
    header, sig_line, trusted, global_line = decode(signature).splitlines()
    require(header.startswith(b'untrusted comment: ') and trusted.startswith(b'trusted comment: '),
            'Invalid minisign envelope')
    packet = decode(sig_line)
    require(len(key) == 42 and key[:2] == b'Ed' and len(packet) == 74 and
            packet[2:10] == key[2:10] and packet[:2] in (b'ED', b'Ed'), 'Unexpected signing key or algorithm')
    verifier = Ed25519PublicKey.from_public_bytes(key[10:])
    payload = hashlib.blake2b(installer).digest() if packet[:2] == b'ED' else installer
    verifier.verify(packet[10:], payload)
    comment = trusted.removeprefix(b'trusted comment: ')
    verifier.verify(decode(global_line), packet[10:] + comment)
    versions = [item for item in comment.split(b'\t') if item.startswith(b'version:')]
    require(versions == [b'version:' + version.encode()], 'Signed version mismatch')


def read(path, limit):
    require(not path.is_symlink() and path.is_file(), 'Expected a regular file')
    with path.open('rb') as file:
        data = file.read(limit + 1)
    require(0 < len(data) <= limit, 'Empty or oversized artifact')
    return data


def write_atomic(path, data, directory):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        try:
            tmp.write(data)
            tmp.flush()
            os.fchmod(tmp.fileno(), 0o644)
            os.fsync(tmp.fileno())
            os.replace(tmp.name, path)
            os.fsync(directory)
        finally:
            Path(tmp.name).unlink(missing_ok=True)


def publish(exe, sig, manifest, root=ROOT, config=CONFIG):
    # Derive every destination from validated data. Relay names have timestamps.
    feed = json.loads(read(manifest, 65536))
    version = feed['version']
    require(re.fullmatch(VERSION, version), 'Expected a stable three-part version')
    name = f'Tandem_{version}_x64-setup.exe'
    signature = read(sig, 8192).decode('ascii').strip()
    url = 'https://tandem.axolet.com/desktop/' + name
    require(feed == {'version': version, 'platforms': {
        'windows-x86_64': {'url': url, 'signature': signature}
    }}, 'Unexpected feed fields, URL or signature')
    package = read(exe, 250 * 1024 * 1024)
    require(package.startswith(b'MZ'), 'Expected a Windows installer')
    key = json.loads(config.read_text())['plugins']['updater']['pubkey']
    verify(key, signature, package, version)
    latest = root / 'latest.json'
    root.mkdir(exist_ok=True)
    directory = os.open(root, os.O_DIRECTORY | os.O_RDONLY)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX)
        if latest.exists():
            current = json.loads(read(latest, 65536))['version']
            require(re.fullmatch(VERSION, current) and
                    tuple(map(int, current.split('.'))) <= tuple(map(int, version.split('.'))),
                    'Refusing a rollback')
        files = [(root / name, package), (root / (name + '.sig'), signature.encode())]
        for path, data in files:
            if path.exists():
                require(read(path, len(data)) == data, 'Release artifact already exists with different bytes')
        for path, data in files:
            if not path.exists():
                write_atomic(path, data, directory)
        page = Path(__file__).with_name('download.html').read_text(encoding='utf-8')
        page = page.replace('@INSTALLER@', name).replace('@VERSION@', version)
        page = page.replace('@SIZE@', f'{len(package) / 1e6:.1f}')
        write_atomic(root / 'index.html', page.encode(), directory)
        write_atomic(latest, json.dumps(feed, indent=2).encode() + b'\n', directory)
    finally:
        os.close(directory)
    return url


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ('installer', 'signature', 'manifest'):
        parser.add_argument(field, type=Path)
    args = parser.parse_args()
    try:
        print(publish(args.installer, args.signature, args.manifest))
    except InvalidSignature:
        parser.error('Invalid installer or trusted comment signature')
    except (ValueError, KeyError, TypeError, OSError) as exc:
        parser.error(str(exc))
