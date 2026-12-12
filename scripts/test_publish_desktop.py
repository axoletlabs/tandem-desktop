"""Release checks use a temporary key and never touch the live feed."""
import base64
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

spec = importlib.util.spec_from_file_location('release', Path(__file__).with_name('publish-desktop.py'))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


def encode(data):
    return base64.b64encode(data).decode()


class PublishTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name)
        self.root = base / 'site'
        self.exe = base / 'timestamp-installer.exe'
        self.sig = base / 'timestamp-installer.exe.sig'
        self.feed = base / 'timestamp-latest.json'
        self.config = base / 'config.json'
        self.key = Ed25519PrivateKey.generate()
        raw = self.key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        public = encode(('untrusted comment: key\n' + encode(b'Ed12345678' + raw)).encode())
        self.config.write_text(json.dumps({'plugins': {'updater': {'pubkey': public}}}))
        self.prepare()

    def prepare(self, version='0.1.1', data=b'MZ-test', signed=None):
        self.exe.write_bytes(data)
        signature = self.key.sign(hashlib.blake2b(data).digest())
        comment = 'timestamp:123\tfile:installer.exe\tversion:' + (signed or version)
        envelope = '\n'.join(['untrusted comment: test', encode(b'ED12345678' + signature),
                              'trusted comment: ' + comment, encode(self.key.sign(signature + comment.encode()))])
        self.sig.write_text(encode(envelope.encode()))
        target = {'url': f'https://tandem.axolet.com/desktop/Tandem_{version}_x64-setup.exe',
                  'signature': self.sig.read_text()}
        self.feed.write_text(json.dumps({'version': version, 'platforms': {'windows-x86_64': target}}))

    def publish(self):
        return release.publish(self.exe, self.sig, self.feed, self.root, self.config)

    def test_manifest_last_and_rollback(self):
        with patch.object(release, 'write_atomic', wraps=release.write_atomic) as write:
            self.publish()
            self.assertEqual([call.args[0].suffix for call in write.call_args_list], ['.exe', '.sig', '.html', '.json'])
        self.publish()
        self.assertIn('./Tandem_0.1.1_x64-setup.exe', (self.root / 'index.html').read_text())
        self.prepare('0.1.2')
        self.publish()
        self.prepare()
        with self.assertRaises(ValueError):
            self.publish()
        self.assertEqual(json.loads((self.root / 'latest.json').read_text())['version'], '0.1.2')

    def test_immutable_version(self):
        self.publish()
        self.prepare(data=b'MZ-changed')
        with self.assertRaises(ValueError):
            self.publish()

    def test_tampered_bytes_and_wrong_version(self):
        self.exe.write_bytes(b'MZ-corrupt')
        with self.assertRaises(InvalidSignature):
            self.publish()
        self.prepare(signed='0.1.0')
        with self.assertRaises(ValueError):
            self.publish()
        self.assertFalse((self.root / 'latest.json').exists())

    def test_insecure_url_or_swapped_signature(self):
        self.feed.write_text(self.feed.read_text().replace('https:', 'http:'))
        with self.assertRaises(ValueError):
            self.publish()
        self.prepare()
        self.sig.write_text('broken')
        with self.assertRaises(ValueError):
            self.publish()


if __name__ == '__main__':
    unittest.main()
