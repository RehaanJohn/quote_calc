"""Extract a verified ELF64 AppImage without executing its static launcher."""
import struct
import subprocess
import sys
from pathlib import Path

image, destination = sys.argv[1:]
data = Path(image).read_bytes()
if data[:6] != b'\x7fELF\x02\x01':
    raise ValueError('Expected a little-endian ELF64 AppImage')
header = struct.unpack_from('<16sHHIQQQIHHHHHH', data)
section_offset, section_size, section_count = header[6], header[11], header[12]
if section_size < 64 or not section_count:
    raise ValueError('Missing ELF section table')
offset = section_offset + section_size * section_count
for index in range(section_count):
    section = struct.unpack_from('<IIQQQQIIQQ', data, section_offset + index * section_size)
    if section[1] != 8:  # SHT_NOBITS has no file contents.
        offset = max(offset, section[4] + section[5])
if data[offset:offset + 4] != b'hsqs':
    raise ValueError('Expected a SquashFS filesystem immediately after ELF data')
subprocess.run(['unsquashfs', '-no-progress', '-offset', str(offset), '-d', destination, image], check=True)
