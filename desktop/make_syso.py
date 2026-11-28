"""Génère rsrc_windows_amd64.syso : icône + manifeste pour PhotoEditor.exe.
Usage : python3 make_syso.py icon.png"""
import io, struct, sys
from PIL import Image

src = Image.open(sys.argv[1]).convert('RGBA')
sizes = [16, 24, 32, 48, 64, 128, 256]
images = []
for s in sizes:
    b = io.BytesIO(); src.resize((s, s), Image.LANCZOS).save(b, 'PNG'); images.append((s, b.getvalue()))

manifest = b'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity version="1.0.0.0" processorArchitecture="amd64" name="PhotoEditor" type="win32"/>
  <description>PhotoEditor</description>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges>
    <requestedExecutionLevel level="asInvoker" uiAccess="false"/>
  </requestedPrivileges></security></trustInfo>
  <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings>
    <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true</dpiAware>
  </windowsSettings></application>
</assembly>'''

grp = struct.pack('<HHH', 0, 1, len(images))
for i, (s, data) in enumerate(images):
    grp += struct.pack('<BBBBHHIH', 0 if s >= 256 else s, 0 if s >= 256 else s, 0, 0, 1, 32, len(data), i + 1)

LANG = 0x0409
# arbre : type -> [(id, données)]
tree = [(3, [(i + 1, d) for i, (_, d) in enumerate(images)]), (14, [(1, grp)]), (24, [(1, manifest)])]

# --- disposition : répertoires, puis entrées de données, puis données
def dir_size(n): return 16 + 8 * n
root_size = dir_size(len(tree))
offset = root_size
type_dirs = []
for t, items in tree:
    type_dirs.append(offset); offset += dir_size(len(items))
name_dirs = []
for t, items in tree:
    lst = []
    for _ in items:
        lst.append(offset); offset += dir_size(1)
    name_dirs.append(lst)
data_entries = []
for t, items in tree:
    lst = []
    for _ in items:
        lst.append(offset); offset += 16
    data_entries.append(lst)
data_offs = []
for t, items in tree:
    lst = []
    for _, d in items:
        offset = (offset + 7) & ~7
        lst.append(offset); offset += len(d)
    data_offs.append(lst)
total = (offset + 7) & ~7

buf = bytearray(total)
def put(off, b): buf[off:off + len(b)] = b
def dirhdr(n): return struct.pack('<IIHHHH', 0, 0, 0, 0, 0, n)
relocs = []
put(0, dirhdr(len(tree)) + b''.join(struct.pack('<II', t, 0x80000000 | type_dirs[i]) for i, (t, _) in enumerate(tree)))
for i, (t, items) in enumerate(tree):
    put(type_dirs[i], dirhdr(len(items)) + b''.join(struct.pack('<II', nid, 0x80000000 | name_dirs[i][j]) for j, (nid, _) in enumerate(items)))
    for j, (nid, d) in enumerate(items):
        put(name_dirs[i][j], dirhdr(1) + struct.pack('<II', LANG, data_entries[i][j]))
        put(data_entries[i][j], struct.pack('<IIII', data_offs[i][j], len(d), 0, 0))
        relocs.append(data_entries[i][j])
        put(data_offs[i][j], d)

# --- fichier COFF
nrel = len(relocs)
hdr_size, sec_size = 20, 40
raw_ptr = hdr_size + sec_size
rel_ptr = raw_ptr + total
sym_ptr = rel_ptr + nrel * 10
coff = struct.pack('<HHIIIHH', 0x8664, 1, 0, sym_ptr, 1, 0, 0)
coff += struct.pack('<8sIIIIIIHHI', b'.rsrc', 0, 0, total, raw_ptr, rel_ptr, 0, nrel, 0, 0x40000040)
coff += bytes(buf)
for r in relocs:
    coff += struct.pack('<IIH', r, 0, 3)  # IMAGE_REL_AMD64_ADDR32NB
coff += struct.pack('<8sIhHBB', b'.rsrc', 0, 1, 0, 3, 0)
coff += struct.pack('<I', 4)  # table des chaînes vide
open('rsrc_windows_amd64.syso', 'wb').write(coff)
print('ok', len(coff), 'octets')
