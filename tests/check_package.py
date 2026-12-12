"""Check exact assets and reproducible dependency declarations without executing code."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
manifest = json.loads((ROOT / 'sovra-workspace.json').read_text())
assert manifest['api_version'] == 3
assert manifest['entry'] in manifest['assets']
assert set(manifest['assets']) == {str(path.relative_to(ROOT)) for path in (ROOT / 'workspace').iterdir()}
for name, digest in manifest['assets'].items():
    path = ROOT / name
    assert name.startswith('workspace/') and '..' not in name and not path.is_symlink()
    assert hashlib.sha256(path.read_bytes()).hexdigest() == digest, name
    assert path.stat().st_size <= 512 * 1024
lock = json.loads((ROOT / 'sovra-dependencies.json').read_text())
assert lock['version'] == json.loads((ROOT / '.claude-plugin/plugin.json').read_text())['version'] == '1.0.1'
assert {dep['name'] for dep in lock['dependencies']} == {'market', 'yahoo'}
for dep in lock['dependencies']:
    assert len(dep['commit']) == 40 and all(c in '0123456789abcdef' for c in dep['commit'])
    assert dep['repository']['owner'] == 'Sovra-AI'
print('PASS: package checksums, size budgets, versions and immutable dependencies')
