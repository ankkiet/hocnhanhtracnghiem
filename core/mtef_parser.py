"""
Trình giải mã thuần Python cho công thức toán học Microsoft Equation Editor 3.0
(OLE ProgID="Equation.3", MTEF v2/v3) và MathType (OLE ProgID="Equation.DSMT4", MTEF v5)
nhúng trong tệp Word (.docx) sang mã LaTeX chuẩn.
"""

import re
import struct
from typing import Dict, List, Optional, Tuple

OLE2_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
_FREE_SECT = 0xFFFFFFFF
_END_OF_CHAIN = 0xFFFFFFFE
_MIN_VALID_SECTOR = 0xFFFFFFFA

# Bảng ánh xạ mã byte font Symbol (Equation Editor 3.0 / WMF) -> LaTeX
SYMBOL_BYTE_TO_LATEX: Dict[int, str] = {
    0x20: " ",
    0x21: "!",
    0x22: r"\forall ",
    0x24: r"\exists ",
    0x25: "%",
    0x26: "&",
    0x27: r"\ni ",
    0x28: "(",
    0x29: ")",
    0x2A: "*",
    0x2B: "+",
    0x2C: ",",
    0x2D: "-",
    0x2E: ".",
    0x2F: "/",
    0x3A: ":",
    0x3B: ";",
    0x3C: "<",
    0x3D: "=",
    0x3E: ">",
    0x3F: "?",
    0x40: r"\cong ",
    0x41: r"\mathrm{A}",
    0x42: r"\mathrm{B}",
    0x43: r"\mathrm{X}",
    0x44: r"\Delta ",
    0x45: r"\mathrm{E}",
    0x46: r"\Phi ",
    0x47: r"\Gamma ",
    0x48: r"\mathrm{H}",
    0x49: r"\mathrm{I}",
    0x4A: r"\vartheta ",
    0x4B: r"\mathrm{K}",
    0x4C: r"\Lambda ",
    0x4D: r"\mathrm{M}",
    0x4E: r"\mathrm{N}",
    0x4F: r"\mathrm{O}",
    0x50: r"\Pi ",
    0x51: r"\Theta ",
    0x52: r"\mathrm{P}",
    0x53: r"\Sigma ",
    0x54: r"\mathrm{T}",
    0x55: r"\Upsilon ",
    0x56: r"\varsigma ",
    0x57: r"\Omega ",
    0x58: r"\Xi ",
    0x59: r"\Psi ",
    0x5A: r"\mathrm{Z}",
    0x5B: "[",
    0x5C: r"\therefore ",
    0x5D: "]",
    0x5E: r"\perp ",
    0x5F: "_",
    0x61: r"\alpha ",
    0x62: r"\beta ",
    0x63: r"\chi ",
    0x64: r"\delta ",
    0x65: r"\varepsilon ",
    0x66: r"\varphi ",
    0x67: r"\gamma ",
    0x68: r"\eta ",
    0x69: r"\iota ",
    0x6A: r"\phi ",
    0x6B: r"\kappa ",
    0x6C: r"\lambda ",
    0x6D: r"\mu ",
    0x6E: r"\nu ",
    0x6F: "o",
    0x70: r"\pi ",
    0x71: r"\theta ",
    0x72: r"\rho ",
    0x73: r"\sigma ",
    0x74: r"\tau ",
    0x75: r"\upsilon ",
    0x76: r"\varpi ",
    0x77: r"\omega ",
    0x78: r"\xi ",
    0x79: r"\psi ",
    0x7A: r"\zeta ",
    0x7B: r"\{",
    0x7C: "|",
    0x7D: r"\}",
    0x7E: r"\sim ",
    0xA3: r"\leq ",
    0xA4: "/",
    0xA5: r"\infty ",
    0xA6: "f",
    0xA7: r"\clubsuit ",
    0xA8: r"\diamondsuit ",
    0xA9: r"\heartsuit ",
    0xAA: r"\spadesuit ",
    0xAB: r"\leftrightarrow ",
    0xAC: r"\leftarrow ",
    0xAD: r"\uparrow ",
    0xAE: r"\rightarrow ",
    0xAF: r"\downarrow ",
    0xB0: r"^{\circ}",
    0xB1: r"\pm ",
    0xB2: r"''",
    0xB3: r"\geq ",
    0xB4: r"\times ",
    0xB5: r"\propto ",
    0xB6: r"\partial ",
    0xB7: r"\bullet ",
    0xB8: r"\div ",
    0xB9: r"\neq ",
    0xBA: r"\equiv ",
    0xBB: r"\approx ",
    0xBC: r"\dots ",
    0xBD: "|",
    0xBE: "-",
    0xBF: r"\hookleftarrow ",
    0xC0: r"\aleph ",
    0xC1: r"\Im ",
    0xC2: r"\Re ",
    0xC3: r"\wp ",
    0xC4: r"\otimes ",
    0xC5: r"\oplus ",
    0xC6: r"\emptyset ",
    0xC7: r"\cap ",
    0xC8: r"\cup ",
    0xC9: r"\supset ",
    0xCA: r"\supseteq ",
    0xCB: r"\not\subset ",
    0xCC: r"\subset ",
    0xCD: r"\subseteq ",
    0xCE: r"\in ",
    0xCF: r"\notin ",
    0xD0: r"\angle ",
    0xD1: r"\nabla ",
    0xD4: r"\prod ",
    0xD6: r"\sqrt{}",
    0xD7: r"\cdot ",
    0xD8: r"\neg ",
    0xD9: r"\wedge ",
    0xDA: r"\vee ",
    0xDB: r"\Leftrightarrow ",
    0xDC: r"\Leftarrow ",
    0xDD: r"\Uparrow ",
    0xDE: r"\Rightarrow ",
    0xDF: r"\Downarrow ",
    0xE0: r"\lozenge ",
    0xE1: r"\langle ",
    0xE5: r"\sum ",
    0xF1: r"\rangle ",
    0xF2: r"\int ",
}

# Bảng ánh xạ mã byte font MT Extra -> LaTeX
MTEXTRA_BYTE_TO_LATEX: Dict[int, str] = {
    0x20: " ",
    0x22: r"\prime ",
    0x23: r"\prime\prime ",
    0x24: r"\prime\prime\prime ",
    0x25: r"\backprime ",
    0x31: r"\parallel ",
    0x32: r"\nparallel ",
    0x3D: r"\approx ",
    0x43: r"\cdots ",
    0x44: r"\ddots ",
    0x4C: r"\ell ",
    0x4D: r"\mp ",
    0x4E: r"\nabla ",
    0x56: r"\vdots ",
    0x5C: r"\setminus ",
    0x61: r"\angle ",
    0x62: r"\measuredangle ",
    0x63: r"\sphericalangle ",
    0x68: r"\hbar ",
    0x6C: r"\ell ",
    0x70: r"\perp ",
    0x74: r"\triangle ",
}

# Bảng ánh xạ Unicode MTCode / Unicode toán học -> LaTeX
UNICODE_TO_LATEX: Dict[int, str] = {
    0x00A0: " ",
    0x00B0: r"^{\circ}",
    0x00B1: r"\pm ",
    0x00B7: r"\cdot ",
    0x00D7: r"\times ",
    0x00F7: r"\div ",
    0x0391: r"\mathrm{A}",
    0x0392: r"\mathrm{B}",
    0x0393: r"\Gamma ",
    0x0394: r"\Delta ",
    0x0395: r"\mathrm{E}",
    0x0396: r"\mathrm{Z}",
    0x0397: r"\mathrm{H}",
    0x0398: r"\Theta ",
    0x0399: r"\mathrm{I}",
    0x039A: r"\mathrm{K}",
    0x039B: r"\Lambda ",
    0x039C: r"\mathrm{M}",
    0x039D: r"\mathrm{N}",
    0x039E: r"\Xi ",
    0x039F: r"\mathrm{O}",
    0x03A0: r"\Pi ",
    0x03A1: r"\mathrm{P}",
    0x03A3: r"\Sigma ",
    0x03A4: r"\mathrm{T}",
    0x03A5: r"\Upsilon ",
    0x03A6: r"\Phi ",
    0x03A7: r"\mathrm{X}",
    0x03A8: r"\Psi ",
    0x03A9: r"\Omega ",
    0x03B1: r"\alpha ",
    0x03B2: r"\beta ",
    0x03B3: r"\gamma ",
    0x03B4: r"\delta ",
    0x03B5: r"\varepsilon ",
    0x03B6: r"\zeta ",
    0x03B7: r"\eta ",
    0x03B8: r"\theta ",
    0x03B9: r"\iota ",
    0x03BA: r"\kappa ",
    0x03BB: r"\lambda ",
    0x03BC: r"\mu ",
    0x03BD: r"\nu ",
    0x03BE: r"\xi ",
    0x03BF: "o",
    0x03C0: r"\pi ",
    0x03C1: r"\rho ",
    0x03C2: r"\varsigma ",
    0x03C3: r"\sigma ",
    0x03C4: r"\tau ",
    0x03C5: r"\upsilon ",
    0x03C6: r"\varphi ",
    0x03C7: r"\chi ",
    0x03C8: r"\psi ",
    0x03C9: r"\omega ",
    0x03D1: r"\vartheta ",
    0x03D5: r"\phi ",
    0x03D6: r"\varpi ",
    0x2022: r"\bullet ",
    0x2026: r"\dots ",
    0x2032: "'",
    0x2033: "''",
    0x210F: r"\hbar ",
    0x2113: r"\ell ",
    0x2190: r"\leftarrow ",
    0x2191: r"\uparrow ",
    0x2192: r"\rightarrow ",
    0x2193: r"\downarrow ",
    0x2194: r"\leftrightarrow ",
    0x21D0: r"\Leftarrow ",
    0x21D2: r"\Rightarrow ",
    0x21D4: r"\Leftrightarrow ",
    0x2200: r"\forall ",
    0x2202: r"\partial ",
    0x2203: r"\exists ",
    0x2205: r"\emptyset ",
    0x2207: r"\nabla ",
    0x2208: r"\in ",
    0x2209: r"\notin ",
    0x220B: r"\ni ",
    0x220F: r"\prod ",
    0x2211: r"\sum ",
    0x2212: "-",
    0x2213: r"\mp ",
    0x2217: "*",
    0x221A: r"\sqrt{}",
    0x221D: r"\propto ",
    0x221E: r"\infty ",
    0x2220: r"\angle ",
    0x2225: r"\parallel ",
    0x2227: r"\wedge ",
    0x2228: r"\vee ",
    0x2229: r"\cap ",
    0x222A: r"\cup ",
    0x222B: r"\int ",
    0x222C: r"\iint ",
    0x222D: r"\iiint ",
    0x222E: r"\oint ",
    0x2234: r"\therefore ",
    0x2235: r"\because ",
    0x223C: r"\sim ",
    0x2245: r"\cong ",
    0x2248: r"\approx ",
    0x2260: r"\neq ",
    0x2261: r"\equiv ",
    0x2264: r"\leq ",
    0x2265: r"\geq ",
    0x226A: r"\ll ",
    0x226B: r"\gg ",
    0x2282: r"\subset ",
    0x2283: r"\supset ",
    0x2284: r"\not\subset ",
    0x2286: r"\subseteq ",
    0x2287: r"\supseteq ",
    0x2295: r"\oplus ",
    0x2297: r"\otimes ",
    0x22A5: r"\perp ",
    0x22C5: r"\cdot ",
    0x22EE: r"\vdots ",
    0x22EF: r"\cdots ",
    0x22F1: r"\ddots ",
    0x27E8: r"\langle ",
    0x27E9: r"\rangle ",
}

# Ánh xạ tên hàm chuẩn sang lệnh LaTeX
_KNOWN_MATH_FUNCTIONS = (
    "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh",
    "sin", "cos", "tan", "cot", "sec", "csc",
    "log", "ln", "lg", "lim", "max", "min", "sup", "inf",
    "exp", "det", "gcd", "deg", "dim", "arg", "ker",
)
_FUNC_RE = re.compile(
    r'(?<![\\a-zA-Z])(' + '|'.join(_KNOWN_MATH_FUNCTIONS) + r')(?![a-zA-Z])'
)

# Hằng số template selector trong MTEF
_FENCE_TEMPLATES: Dict[int, Tuple[str, str]] = {
    0: (r"\langle ", r"\rangle "),
    1: ("(", ")"),
    2: (r"\{", r"\}"),
    3: ("[", "]"),
    4: ("|", "|"),
    5: (r"\|", r"\|"),
    6: (r"\lfloor ", r"\rfloor "),
    7: (r"\lceil ", r"\rceil "),
    8: (r"\{", r"\{"),
    9: (r"\}", r"\}"),
    38: (r"\}", r"\{"),
    39: (r"\{", ")"),
    40: ("(", r"\}"),
}

_BIGOP_TEMPLATES: Dict[int, str] = {
    15: r"\int",
    16: r"\sum",
    17: r"\prod",
    18: r"\coprod",
    19: r"\bigcup",
    20: r"\bigcap",
    21: r"\int",
    22: r"\sum",
}


def _read_sector(data: bytes, sect_idx: int, sector_size: int) -> bytes:
    """Đọc đúng 1 sector từ bộ đệm OLE2 theo chỉ số sector."""
    offset = (sect_idx + 1) * sector_size
    if offset < 0 or offset >= len(data):
        return b""
    return data[offset : offset + sector_size]


def _read_chain(
    start_sect: int,
    fat_table: List[int],
    sector_size: int,
    data: bytes,
    max_bytes: Optional[int] = None,
) -> bytes:
    """Đọc chuỗi các sector liên tiếp theo bảng FAT/MiniFAT, chống vòng lặp vô hạn."""
    out = bytearray()
    sect = start_sect
    seen = set()
    while sect < _MIN_VALID_SECTOR and sect not in seen:
        seen.add(sect)
        chunk = _read_sector(data, sect, sector_size)
        if not chunk:
            break
        out.extend(chunk)
        if max_bytes is not None and len(out) >= max_bytes:
            break
        sect = fat_table[sect] if sect < len(fat_table) else _END_OF_CHAIN
    return bytes(out[:max_bytes] if max_bytes is not None else out)


def extract_ole_stream(data: bytes, stream_name: str = "Equation Native") -> Optional[bytes]:
    """
    Trích xuất luồng nhị phân bên trong tệp OLE2 Compound File Binary Format (CFBF)
    hoàn toàn bằng Python chuẩn (không phụ thuộc thư viện ngoài).
    """
    if not data or len(data) < 512 or not data.startswith(OLE2_MAGIC):
        return None

    try:
        major_ver = struct.unpack_from("<H", data, 26)[0]
        sector_shift = struct.unpack_from("<H", data, 30)[0]
        mini_shift = struct.unpack_from("<H", data, 32)[0]
        if sector_shift not in (9, 12) or mini_shift < 3 or mini_shift > sector_shift:
            return None

        sector_size = 1 << sector_shift
        mini_sector_size = 1 << mini_shift

        dir_start = struct.unpack_from("<I", data, 48)[0]
        mini_cutoff = struct.unpack_from("<I", data, 56)[0]
        minifat_start = struct.unpack_from("<I", data, 60)[0]
        difat_start = struct.unpack_from("<I", data, 68)[0]
        num_difat = struct.unpack_from("<I", data, 72)[0]

        difat_entries = list(struct.unpack_from("<109I", data, 76))
        if num_difat > 0 and difat_start < _MIN_VALID_SECTOR:
            curr_difat = difat_start
            seen_difat = set()
            ints_per_sect = sector_size // 4
            while curr_difat < _MIN_VALID_SECTOR and curr_difat not in seen_difat and len(seen_difat) < 4096:
                seen_difat.add(curr_difat)
                sect_bytes = _read_sector(data, curr_difat, sector_size)
                if len(sect_bytes) < sector_size:
                    break
                vals = struct.unpack_from(f"<{ints_per_sect}I", sect_bytes, 0)
                difat_entries.extend(vals[:-1])
                curr_difat = vals[-1]

        fat_table: List[int] = []
        ints_per_sect = sector_size // 4
        for fat_sect in difat_entries:
            if fat_sect >= _MIN_VALID_SECTOR:
                continue
            sect_bytes = _read_sector(data, fat_sect, sector_size)
            if len(sect_bytes) < sector_size:
                continue
            fat_table.extend(struct.unpack_from(f"<{ints_per_sect}I", sect_bytes, 0))

        dir_bytes = _read_chain(dir_start, fat_table, sector_size, data)
        if len(dir_bytes) < 128:
            return None

        minifat_table: List[int] = []
        if minifat_start < _MIN_VALID_SECTOR:
            mf_bytes = _read_chain(minifat_start, fat_table, sector_size, data)
            if mf_bytes:
                count_mf = len(mf_bytes) // 4
                minifat_table = list(struct.unpack_from(f"<{count_mf}I", mf_bytes, 0))

        root_start = struct.unpack_from("<I", dir_bytes, 116)[0]
        root_size = (
            struct.unpack_from("<Q", dir_bytes, 120)[0]
            if major_ver == 4
            else struct.unpack_from("<I", dir_bytes, 120)[0]
        )
        mini_stream = (
            _read_chain(root_start, fat_table, sector_size, data, max_bytes=root_size)
            if root_start < _MIN_VALID_SECTOR and root_size > 0
            else b""
        )

        target_lower = stream_name.lower()
        for off in range(0, len(dir_bytes) - 127, 128):
            entry = dir_bytes[off : off + 128]
            name_len = struct.unpack_from("<H", entry, 64)[0]
            obj_type = entry[66]
            if obj_type != 2 or name_len < 2 or name_len > 64:
                continue
            entry_name = entry[: name_len - 2].decode("utf-16le", errors="ignore").strip("\x00\x01\x02\x03 ")
            if entry_name.lower() != target_lower:
                continue

            start_sect = struct.unpack_from("<I", entry, 116)[0]
            stream_size = (
                struct.unpack_from("<Q", entry, 120)[0]
                if major_ver == 4
                else struct.unpack_from("<I", entry, 120)[0]
            )
            if stream_size == 0:
                return b""

            if stream_size < mini_cutoff and mini_stream:
                out = bytearray()
                sect = start_sect
                seen = set()
                while sect < _MIN_VALID_SECTOR and sect not in seen and len(out) < stream_size:
                    seen.add(sect)
                    m_off = sect * mini_sector_size
                    if m_off >= len(mini_stream):
                        break
                    out.extend(mini_stream[m_off : m_off + mini_sector_size])
                    sect = minifat_table[sect] if sect < len(minifat_table) else _END_OF_CHAIN
                return bytes(out[:stream_size])

            return _read_chain(start_sect, fat_table, sector_size, data, max_bytes=stream_size)
    except Exception:
        return None

    return None


def extract_mtef_from_ole(data: bytes) -> Optional[bytes]:
    """Tách khối dữ liệu MTEF thuần từ tệp nhị phân OLE2 hoặc luồng Equation Native."""
    if not data or len(data) < 12:
        return None

    stream = extract_ole_stream(data, "Equation Native") if data.startswith(OLE2_MAGIC) else data
    if not stream or len(stream) < 12:
        return None

    try:
        cb_hdr = struct.unpack_from("<H", stream, 0)[0]
        cb_obj = struct.unpack_from("<I", stream, 8)[0]
        if cb_hdr < 12 or cb_hdr >= len(stream) or cb_obj == 0:
            return None
        return stream[cb_hdr : min(len(stream), cb_hdr + cb_obj)]
    except Exception:
        return None


def _decode_char(
    char_code: Optional[int],
    font_pos: Optional[int],
    typeface: int,
    font_defs: Dict[int, str],
    style_fonts: Dict[int, str],
    ver: int,
) -> str:
    """Giải mã ký tự MTEF (dựa vào phiên bản MTEF, typeface, font và MTCode) sang LaTeX."""
    # Khoảng trắng do MathType sinh ra
    if typeface in (22, 24) and char_code is not None:
        if 0xEF00 <= char_code <= 0xEF08:
            return " " if char_code in (0xEF02, 0xEF03, 0xEF04) else ""

    if char_code is not None:
        if 0xEF00 <= char_code <= 0xEF08:
            return " " if char_code in (0xEF02, 0xEF03, 0xEF04) else ""
        if 0xF000 <= char_code <= 0xF0FF:
            low = char_code & 0xFF
            font_name = (font_defs.get(typeface) or style_fonts.get(typeface, "")).lower()
            if "extra" in font_name or typeface == 11:
                return MTEXTRA_BYTE_TO_LATEX.get(low, SYMBOL_BYTE_TO_LATEX.get(low, ""))
            return SYMBOL_BYTE_TO_LATEX.get(low, "")

    font_name = (font_defs.get(typeface) or style_fonts.get(typeface, "")).lower()
    is_symbol_font = "symbol" in font_name
    is_mtextra_font = "mt extra" in font_name or "mtextra" in font_name or typeface == 11

    # Với MTEF v5 có MTCode chuẩn Unicode (not NO_MTCODE): dùng trực tiếp MTCode
    if ver >= 5 and char_code is not None:
        if char_code in UNICODE_TO_LATEX:
            return UNICODE_TO_LATEX[char_code]
        if char_code == 0xF1 and "vni" in font_name:
            return "đ"
        if char_code == 0xD1 and "vni" in font_name:
            return "Đ"
        if char_code in (0x7B, 0x7D):
            return r"\{" if char_code == 0x7B else r"\}"
        if char_code in (0x23, 0x24, 0x25, 0x26, 0x5F):
            return "\\" + chr(char_code)
        if 0x20 <= char_code <= 0x7E:
            return chr(char_code)
        try:
            return chr(char_code)
        except ValueError:
            return ""

    # Trường hợp MTEF v2/v3 (mã glyph theo font) hoặc MTEF v5 với cờ NO_MTCODE (dùng font_pos)
    raw_code = font_pos if font_pos is not None else char_code
    if raw_code is None:
        return ""

    is_symbol = is_symbol_font or (ver <= 3 and typeface in (4, 5, 6))
    if is_mtextra_font:
        code_8 = raw_code & 0xFF
        if code_8 in MTEXTRA_BYTE_TO_LATEX:
            return MTEXTRA_BYTE_TO_LATEX[code_8]

    if is_symbol:
        code_8 = raw_code & 0xFF
        if code_8 in SYMBOL_BYTE_TO_LATEX:
            return SYMBOL_BYTE_TO_LATEX[code_8]

    if raw_code > 0xFF:
        if raw_code in UNICODE_TO_LATEX:
            return UNICODE_TO_LATEX[raw_code]
        try:
            return chr(raw_code)
        except ValueError:
            return ""

    if raw_code in UNICODE_TO_LATEX:
        return UNICODE_TO_LATEX[raw_code]
    if raw_code in (0x7B, 0x7D):
        return r"\{" if raw_code == 0x7B else r"\}"
    if raw_code in (0x23, 0x24, 0x25, 0x26, 0x5F):
        return "\\" + chr(raw_code)
    if 0x20 <= raw_code <= 0x7E:
        return chr(raw_code)
    if 0xA0 <= raw_code <= 0xFF:
        if raw_code == 0xF1 and "vni" in font_name:
            return "đ"
        if raw_code == 0xD1 and "vni" in font_name:
            return "Đ"
        try:
            ch = bytes([raw_code]).decode("cp1252")
            return UNICODE_TO_LATEX.get(ord(ch), ch)
        except Exception:
            return ""
    return ""


def _apply_embellishments(base: str, embell_types: List[int]) -> str:
    """Bọc các dấu phụ (mũ vector, gạch ngang, dấu phẩy đạo hàm...) quanh ký tự gốc."""
    res = base
    for emb in embell_types:
        if emb == 2:
            res = f"\\dot{{{res}}}"
        elif emb == 3:
            res = f"\\ddot{{{res}}}"
        elif emb == 4:
            res = f"\\dddot{{{res}}}"
        elif emb == 5:
            res = f"{res}'"
        elif emb == 6:
            res = f"{res}''"
        elif emb == 8:
            res = f"\\tilde{{{res}}}"
        elif emb == 9:
            res = f"\\hat{{{res}}}"
        elif emb == 10:
            res = f"\\not {res}"
        elif emb == 11:
            res = f"\\vec{{{res}}}"
        elif emb == 12:
            res = f"\\overleftarrow{{{res}}}"
        elif emb == 13:
            res = f"\\overleftrightarrow{{{res}}}"
        elif emb == 17:
            res = f"\\overline{{{res}}}"
        elif emb == 18:
            res = f"{res}'''"
        elif emb == 19:
            res = f"\\overset{{\\frown}}{{{res}}}"
        elif emb == 31:
            res = f"\\underline{{{res}}}"
    return res


def _clean_slot(text: str) -> str:
    return text.strip()


def _format_bigop(op_cmd: str, slots: List[str], variation: int, chars: List[str]) -> str:
    """Định dạng các toán tử lớn (tích phân, tổng sigma, tích pi...) sang LaTeX."""
    # Kiểm tra variation cho tích phân bội hoặc tích phân đường kín
    if op_cmd == r"\int":
        if variation & 0x0010:
            op_cmd = r"\oint"
        elif variation & 0x0008:
            op_cmd = r"\iiint"
        elif variation & 0x0004:
            op_cmd = r"\iint"
    elif chars:
        first_c = chars[0].strip()
        if first_c in (r"\iint", r"\iiint", r"\oint", r"\sum", r"\prod", r"\coprod"):
            op_cmd = first_c

    main = _clean_slot(slots[0]) if len(slots) >= 1 else ""
    upper = ""
    lower = ""
    if len(slots) >= 3:
        upper = _clean_slot(slots[1])
        lower = _clean_slot(slots[2])
    elif len(slots) == 2:
        if (variation & 0x03) == 0x01:
            lower = _clean_slot(slots[1])
        else:
            upper = _clean_slot(slots[1])

    bounds = ""
    if lower:
        bounds += f"_{{{lower}}}"
    if upper:
        bounds += f"^{{{upper}}}"

    return f"{op_cmd}{bounds} {main}".strip()


def _format_template(
    selector: int,
    variation: int,
    slots: List[str],
    slot_kinds: List[str],
    chars: List[str],
) -> str:
    """Chuyển đổi bản ghi TMPL (selector + slots) sang cú pháp LaTeX tương ứng."""
    # 1. Các cặp ngoặc / giá trị tuyệt đối / hệ phương trình
    if selector in _FENCE_TEMPLATES:
        left_sym, right_sym = _FENCE_TEMPLATES[selector]
        inner = _clean_slot(slots[0]) if slots else ""
        # Hệ phương trình dùng ngoặc nhọn trái + PILE/MATRIX nhiều dòng
        if selector == 2 and (variation & 0x03) == 0x01 and slot_kinds and slot_kinds[0] in ("pile", "matrix"):
            m = re.match(r'^\\begin\{(?:aligned|matrix)\}(.*)\\end\{(?:aligned|matrix)\}$', inner, re.DOTALL)
            if m:
                return f"\\begin{{cases}}{m.group(1)}\\end{{cases}}"
        # Một số file MTEF cũ đặt variation=0 cho cặp ngoặc mặc định cả hai phía
        mask = variation & 0x03
        has_left = True if mask == 0 else bool(mask & 0x01)
        has_right = True if mask == 0 else bool(mask & 0x02)
        l_delim = f"\\left{left_sym}" if has_left else r"\left."
        r_delim = f"\\right{right_sym}" if has_right else r"\right."
        return f"{l_delim} {inner} {r_delim}".strip()

    # 2. Căn thức (tmROOT = 10)
    if selector == 10:
        radicand = _clean_slot(slots[0]) if len(slots) >= 1 else ""
        degree = _clean_slot(slots[1]) if len(slots) >= 2 else ""
        if degree:
            return f"\\sqrt[{degree}]{{{radicand}}}"
        return f"\\sqrt{{{radicand}}}"

    # 3. Phân số (tmFRACT = 11, tmSLFRACT = 41)
    if selector in (11, 41):
        num = _clean_slot(slots[0]) if len(slots) >= 1 else ""
        den = _clean_slot(slots[1]) if len(slots) >= 2 else ""
        if selector == 41 or (selector == 11 and (variation & 0x02)):
            return f"{num}/{den}"
        return f"\\frac{{{num}}}{{{den}}}"

    # 4. Gạch dưới / Gạch trên đầu (tmUBAR = 12, tmOBAR = 13)
    if selector == 12:
        inner = _clean_slot(slots[0]) if slots else ""
        return f"\\underline{{{inner}}}"
    if selector == 13:
        inner = _clean_slot(slots[0]) if slots else ""
        if variation & 0x01:
            return f"\\overline{{\\overline{{{inner}}}}}"
        return f"\\overline{{{inner}}}"

    # 5. Mũi tên có chữ trên/dưới (tmARROW = 14)
    if selector == 14:
        top = _clean_slot(slots[0]) if len(slots) >= 1 else ""
        bot = _clean_slot(slots[1]) if len(slots) >= 2 else ""
        has_left = bool(variation & 0x02)
        has_right = bool(variation & 0x04) or not has_left
        if has_left and has_right:
            cmd = r"\xleftrightarrow"
        elif has_left:
            cmd = r"\xleftarrow"
        else:
            cmd = r"\xrightarrow"
        if bot:
            return f"{cmd}[{bot}]{{{top}}}"
        return f"{cmd}{{{top}}}"

    # 6. Tích phân, tổng, tích, hợp, giao (15..22)
    if selector in _BIGOP_TEMPLATES:
        return _format_bigop(_BIGOP_TEMPLATES[selector], slots, variation, chars)

    # 7. Giới hạn (tmLIM = 23)
    if selector == 23:
        main = _clean_slot(slots[0]) if len(slots) >= 1 else ""
        lower = _clean_slot(slots[1]) if len(slots) >= 2 else ""
        upper = _clean_slot(slots[2]) if len(slots) >= 3 else ""
        if not main or main == "lim":
            main = r"\lim"
        res = main
        if lower:
            res += f"_{{{lower}}}"
        if upper:
            res += f"^{{{upper}}}"
        return res

    # 8. Ngoặc ôm ngang / Ngoặc vuông ngang (tmHBRACE = 24, tmHBRACK = 25)
    if selector in (24, 25):
        main = _clean_slot(slots[0]) if len(slots) >= 1 else ""
        label = _clean_slot(slots[1]) if len(slots) >= 2 else ""
        is_top = bool(variation & 0x01)
        cmd = r"\overbrace" if is_top else r"\underbrace"
        sup_sub = "^" if is_top else "_"
        return f"{cmd}{{{main}}}{sup_sub}{{{label}}}" if label else f"{cmd}{{{main}}}"

    # 9. Phép chia dài (tmLDIV = 26)
    if selector == 26:
        dividend = _clean_slot(slots[0]) if len(slots) >= 1 else ""
        quotient = _clean_slot(slots[1]) if len(slots) >= 2 else ""
        return f"\\overline{{){dividend}}}" if not quotient else f"\\frac{{{dividend}}}{{{quotient}}}"

    # 10. Chỉ số dưới / Chỉ số trên (tmSUB = 27, tmSUP = 28, tmSUBSUP = 29)
    if selector == 27:
        sub_val = next((_clean_slot(s) for s in slots if _clean_slot(s)), "")
        return f"_{{{sub_val}}}" if sub_val else ""
    if selector == 28:
        sup_val = _clean_slot(slots[1]) if len(slots) >= 2 and _clean_slot(slots[1]) else next(
            (_clean_slot(s) for s in slots if _clean_slot(s)), ""
        )
        return f"^{{{sup_val}}}" if sup_val else ""
    if selector == 29:
        sub_val = _clean_slot(slots[0]) if len(slots) >= 1 else ""
        sup_val = _clean_slot(slots[1]) if len(slots) >= 2 else ""
        out = f"_{{{sub_val}}}" if sub_val else ""
        if sup_val:
            out += f"^{{{sup_val}}}"
        return out

    # 11. Ký hiệu Dirac (tmDIRAC = 30)
    if selector == 30:
        left_s = _clean_slot(slots[0]) if len(slots) >= 1 else ""
        right_s = _clean_slot(slots[1]) if len(slots) >= 2 else ""
        if left_s and right_s:
            return f"\\langle {left_s} | {right_s} \\rangle"
        if left_s:
            return f"\\langle {left_s} |"
        return f"| {right_s} \\rangle"

    # 12. Vector / Dấu ngã / Mũ / Cung tròn / Đóng khung (31..37)
    if selector == 31:
        inner = _clean_slot(slots[0]) if slots else ""
        if variation & 0x02 and variation & 0x04:
            return f"\\overleftrightarrow{{{inner}}}"
        if variation & 0x02:
            return f"\\overleftarrow{{{inner}}}"
        return f"\\vec{{{inner}}}" if len(inner) <= 1 else f"\\overrightarrow{{{inner}}}"
    if selector == 32:
        inner = _clean_slot(slots[0]) if slots else ""
        return f"\\tilde{{{inner}}}" if len(inner) <= 1 else f"\\widetilde{{{inner}}}"
    if selector == 33:
        inner = _clean_slot(slots[0]) if slots else ""
        return f"\\hat{{{inner}}}" if len(inner) <= 1 else f"\\widehat{{{inner}}}"
    if selector == 34:
        inner = _clean_slot(slots[0]) if slots else ""
        return f"\\overset{{\\frown}}{{{inner}}}"
    if selector == 36:
        return _clean_slot(slots[0]) if slots else ""
    if selector == 37:
        inner = _clean_slot(slots[0]) if slots else ""
        return f"\\boxed{{{inner}}}"

    return " ".join(_clean_slot(s) for s in slots if _clean_slot(s))


class _MTEFReader:
    """Bộ đọc luồng byte MTEF hỗ trợ cả v2/v3 (Equation Editor 3.0) và v5 (MathType)."""

    def __init__(self, buf: bytes):
        self.buf = buf
        self.pos = 0
        self.ver = buf[0] if buf else 0
        self.font_defs: Dict[int, str] = {}
        self.style_fonts: Dict[int, str] = {}
        self._next_font_idx = 1

    def _eof(self) -> bool:
        return self.pos >= len(self.buf)

    def _u8(self) -> int:
        if self._eof():
            raise EOFError("Unexpected end of MTEF stream")
        val = self.buf[self.pos]
        self.pos += 1
        return val

    def _u16(self) -> int:
        if self.pos + 2 > len(self.buf):
            raise EOFError("Unexpected end of MTEF stream")
        val = struct.unpack_from("<H", self.buf, self.pos)[0]
        self.pos += 2
        return val

    def _cstr(self) -> str:
        start = self.pos
        while self.pos < len(self.buf) and self.buf[self.pos] != 0:
            self.pos += 1
        raw = self.buf[start : self.pos]
        if self.pos < len(self.buf) and self.buf[self.pos] == 0:
            self.pos += 1
        return raw.decode("cp1252", errors="ignore")

    def _read_nudge(self) -> None:
        dx = self._u8()
        dy = self._u8()
        if dx == 128 and dy == 128:
            self.pos += 4

    def _read_dim_array(self) -> None:
        cnt = self._u8()
        got = 0
        while got < cnt and not self._eof():
            b = self._u8()
            for nib in ((b >> 4) & 0xF, b & 0xF):
                if nib == 0xF:
                    got += 1
                    if got >= cnt:
                        break

    def _read_ruler(self) -> None:
        if not self._eof() and self.buf[self.pos] == 7:
            self.pos += 1
        if self._eof():
            return
        n_stops = self._u8()
        self.pos += n_stops * 3

    def _read_variation(self) -> int:
        v = self._u8()
        if v & 0x80:
            v2 = self._u8()
            return (v & 0x7F) | (v2 << 8)
        return v

    def _read_embell_list(self) -> List[int]:
        embells: List[int] = []
        while not self._eof():
            if self.ver <= 3:
                rec = self._u8()
                tag = rec & 0x0F
                opt = (rec >> 4) & 0x0F
            else:
                tag = self._u8()
                opt = self._u8() if 1 <= tag <= 6 else 0
            if tag == 0:
                break
            if tag == 6:
                if opt & 0x08:
                    self._read_nudge()
                embells.append(self._u8())
            else:
                # An toàn nếu luồng lồng nhau không chuẩn
                break
        return embells

    def parse(self) -> str:
        if len(self.buf) < 5:
            return ""
        self.ver = self.buf[0]
        self.pos = 5
        if self.ver >= 5:
            _app_key = self._cstr()
            _eq_opts = self._u8()

        items = self._read_record_list(max_depth=64)
        return "".join(text for _kind, text in items)

    def _read_record_list(self, max_depth: int) -> List[Tuple[str, str]]:
        if max_depth <= 0:
            return []
        results: List[Tuple[str, str]] = []
        while not self._eof():
            try:
                if self.ver <= 4:
                    rec = self._u8()
                    tag = rec & 0x0F
                    opt = (rec >> 4) & 0x0F
                else:
                    tag = self._u8()
                    opt = self._u8() if 1 <= tag <= 6 else 0

                if tag == 0:  # END
                    break

                if tag == 1:  # LINE
                    if opt & 0x08:
                        self._read_nudge()
                    if opt & 0x04:
                        self.pos += 2  # line spacing
                    if opt & 0x02:
                        self._read_ruler()
                    if opt & 0x01:  # xfNULL
                        results.append(("line", ""))
                    else:
                        children = self._read_record_list(max_depth - 1)
                        results.append(("line", "".join(t for _k, t in children)))

                elif tag == 2:  # CHAR
                    if opt & 0x08:
                        self._read_nudge()
                    typeface = self._u8() - 128
                    if self.ver <= 4:
                        char_code = self._u8() if self.ver <= 2 else self._u16()
                        font_pos = None
                        has_embell = bool(opt & 0x02)
                    else:
                        char_code = None if (opt & 0x02) else self._u16()
                        font_pos = self._u8() if (opt & 0x04) else None
                        if opt & 0x10:
                            font_pos = self._u16()
                        has_embell = bool(opt & 0x01)

                    ch_latex = _decode_char(
                        char_code, font_pos, typeface, self.font_defs, self.style_fonts, self.ver
                    )
                    if has_embell:
                        embells = self._read_embell_list()
                        ch_latex = _apply_embellishments(ch_latex, embells)
                    results.append(("char", ch_latex))

                elif tag == 3:  # TMPL
                    if opt & 0x08:
                        self._read_nudge()
                    selector = self._u8()
                    variation = self._read_variation()
                    _tmpl_opts = self._u8()
                    children = self._read_record_list(max_depth - 1)
                    slots: List[str] = []
                    slot_kinds: List[str] = []
                    direct_chars: List[str] = []
                    for kind, text in children:
                        if kind in ("line", "pile", "matrix"):
                            slots.append(text)
                            slot_kinds.append(kind)
                        elif kind == "char":
                            direct_chars.append(text)
                    results.append(
                        ("tmpl", _format_template(selector, variation, slots, slot_kinds, direct_chars))
                    )

                elif tag == 4:  # PILE
                    if opt & 0x08:
                        self._read_nudge()
                    _halign = self._u8()
                    _valign = self._u8()
                    if opt & 0x02:
                        self._read_ruler()
                    children = self._read_record_list(max_depth - 1)
                    lines = [t.strip() for k, t in children if k == "line"]
                    joined = r" \\ ".join(lines)
                    results.append(("pile", f"\\begin{{aligned}} {joined} \\end{{aligned}}" if len(lines) > 1 else joined))

                elif tag == 5:  # MATRIX
                    if opt & 0x08:
                        self._read_nudge()
                    _valign = self._u8()
                    _h_just = self._u8()
                    _v_just = self._u8()
                    rows = self._u8()
                    cols = self._u8()
                    self.pos += (rows + 4) // 4
                    self.pos += (cols + 4) // 4
                    children = self._read_record_list(max_depth - 1)
                    cells = [t.strip() for k, t in children if k == "line"]
                    if rows > 0 and cols > 0:
                        row_strs = []
                        for r in range(rows):
                            row_cells = cells[r * cols : (r + 1) * cols]
                            row_strs.append(" & ".join(row_cells))
                        mat_body = r" \\ ".join(row_strs)
                        results.append(("matrix", f"\\begin{{matrix}} {mat_body} \\end{{matrix}}"))
                    else:
                        results.append(("matrix", " ".join(cells)))

                elif tag == 6:  # EMBELL
                    if opt & 0x08:
                        self._read_nudge()
                    _emb = self._u8()

                elif tag == 7:  # RULER
                    n_stops = self._u8()
                    self.pos += n_stops * 3

                elif tag == 8:  # FONT (v3) / FONT_STYLE_DEF (v5)
                    if self.ver <= 4:
                        tface = self._u8()
                        _style = self._u8()
                        fname = self._cstr()
                        tface_unbiased = tface - 128 if tface >= 128 else tface
                        if tface_unbiased != 0:
                            self.font_defs[-abs(tface_unbiased)] = fname
                    else:
                        _font_def_idx = self._u8()
                        _char_style = self._u8()

                elif tag == 9:  # SIZE
                    lsize = self._u8()
                    if lsize == 101:
                        self.pos += 2
                    elif lsize == 100:
                        self.pos += 3
                    else:
                        self.pos += 1

                elif tag in (10, 11, 12, 13, 14, 20):
                    pass

                elif tag == 15:  # COLOR (v5)
                    self._u8()

                elif tag == 16:  # COLOR_DEF (v5)
                    c_opt = self._u8()
                    self.pos += 8 if (c_opt & 0x01) else 6
                    if c_opt & 0x02:
                        self._cstr()

                elif tag == 17:  # FONT_DEF (v5)
                    _enc_idx = self._u8()
                    fname = self._cstr()
                    self.font_defs[-self._next_font_idx] = fname
                    self._next_font_idx += 1

                elif tag == 18:  # EQN_PREFS (v5)
                    _p_opt = self._u8()
                    self._read_dim_array()
                    self._read_dim_array()
                    n_styles = self._u8()
                    for s_idx in range(1, n_styles + 1):
                        f = self._u8()
                        if f != 0:
                            self._u8()
                            if -f in self.font_defs:
                                self.style_fonts[s_idx] = self.font_defs[-f]

                elif tag == 19:  # ENCODING_DEF (v5)
                    self._cstr()

                else:
                    break
            except EOFError:
                break

        return results


def _postprocess_latex(raw_latex: str) -> str:
    """Chuẩn hóa khoảng trắng và tên hàm toán học sau khi giải mã MTEF."""
    if not raw_latex:
        return ""
    s = raw_latex.replace("\u2212", "-").replace("\xa0", " ")
    s = _FUNC_RE.sub(lambda m: f"\\{m.group(1)} ", s)
    s = re.sub(r"[ \t]+", " ", s).strip()
    return s


def parse_mtef_to_latex(mtef_bytes: bytes) -> str:
    """Giải mã khối byte MTEF (v1-v5) sang chuỗi LaTeX sạch."""
    if not mtef_bytes or len(mtef_bytes) < 5:
        return ""
    ver = mtef_bytes[0]
    if ver not in (1, 2, 3, 4, 5):
        return ""
    try:
        raw = _MTEFReader(mtef_bytes).parse()
        return _postprocess_latex(raw)
    except Exception:
        return ""


def ole_equation_to_latex(ole_bytes: bytes) -> Optional[str]:
    """
    Chuyển đổi tệp nhị phân OLE2 (oleObject*.bin) của Microsoft Equation Editor 3.0
    hoặc MathType sang mã LaTeX. Trả về None nếu không phải công thức MTEF hợp lệ.
    """
    mtef_bytes = extract_mtef_from_ole(ole_bytes)
    if not mtef_bytes:
        return None
    latex = parse_mtef_to_latex(mtef_bytes)
    return latex if latex else None


def _extract_appsmfcc_payload_chunk(payload: bytes, is_first_chunk: bool) -> Tuple[Optional[bytes], int]:
    """Tách dữ liệu MTEF từ một bản ghi comment AppsMFCC của Equation Editor / MathType."""
    if len(payload) < 18 or not payload.startswith(b"AppsMFCC"):
        return None, 0
    _m_ver, total_len, chunk_len = struct.unpack_from("<HII", payload, 8)
    if chunk_len == 0:
        return b"", total_len
    rest = payload[18:]
    if is_first_chunk:
        nul = rest.find(b"\x00")
        if nul != -1 and nul + 1 + chunk_len <= len(rest):
            return rest[nul + 1 : nul + 1 + chunk_len], total_len
    if len(rest) >= chunk_len:
        return rest[:chunk_len], total_len
    return rest, total_len


def extract_mtef_from_wmf_emf(data: bytes) -> Optional[bytes]:
    """
    Trích xuất khối dữ liệu MTEF được Equation Editor 3.0 / MathType nhúng trong comment
    'AppsMFCC' của tệp ảnh WMF (META_ESCAPE 0x0626) hoặc EMF (EMR_GDICOMMENT 70).
    """
    if not data or len(data) < 24 or b"AppsMFCC" not in data:
        return None

    chunks: List[bytes] = []
    expected_total = 0

    try:
        # 1. WMF (Placeable 22B + 18B hoặc chuẩn 18B)
        is_apm = data[:4] == b"\xd7\xcd\xc6\x9a"
        is_std_wmf = len(data) >= 18 and struct.unpack_from("<HH", data, 0) in ((1, 9), (2, 9))
        if is_apm or is_std_wmf:
            pos = 22 if is_apm else 0
            if pos + 18 <= len(data):
                pos += 18
                while pos + 6 <= len(data):
                    rec_size, func = struct.unpack_from("<IH", data, pos)
                    if rec_size < 3:
                        break
                    rec_bytes = data[pos + 6 : pos + rec_size * 2]
                    pos += rec_size * 2
                    if func == 0:
                        break
                    if func == 0x0626 and len(rec_bytes) >= 4:  # META_ESCAPE
                        esc_func, byte_count = struct.unpack_from("<HH", rec_bytes, 0)
                        payload = rec_bytes[4 : 4 + byte_count]
                        if esc_func == 0x000F and payload.startswith(b"AppsMFCC"):
                            part, tot = _extract_appsmfcc_payload_chunk(payload, not chunks)
                            if part is not None:
                                chunks.append(part)
                                if tot > expected_total:
                                    expected_total = tot

        # 2. EMF (EMR_HEADER = 1, chữ ký ' EMF' tại offset 40)
        elif len(data) >= 88 and struct.unpack_from("<I", data, 0)[0] == 1 and b" EMF" in data[:44]:
            pos = 0
            while pos + 8 <= len(data):
                itype, nsize = struct.unpack_from("<II", data, pos)
                if nsize < 8 or pos + nsize > len(data):
                    break
                if itype == 70 and nsize >= 16:  # EMR_GDICOMMENT
                    cb_data = struct.unpack_from("<I", data, pos + 8)[0]
                    payload = data[pos + 12 : pos + 12 + cb_data]
                    if payload.startswith(b"AppsMFCC"):
                        part, tot = _extract_appsmfcc_payload_chunk(payload, not chunks)
                        if part is not None:
                            chunks.append(part)
                            if tot > expected_total:
                                expected_total = tot
                pos += nsize
    except Exception:
        return None

    if not chunks:
        return None

    buf = b"".join(chunks)
    if expected_total > 0 and len(buf) > expected_total:
        buf = buf[:expected_total]

    if len(buf) >= 28 and buf[0] not in (1, 2, 3, 4, 5):
        cb_hdr = struct.unpack_from("<H", buf, 0)[0]
        if cb_hdr == 28:
            unwrapped = extract_mtef_from_ole(buf)
            if unwrapped:
                return unwrapped

    return buf if len(buf) >= 5 and buf[0] in (1, 2, 3, 4, 5) else None


def wmf_equation_to_latex(data: bytes) -> Optional[str]:
    """Chuyển đổi WMF/EMF chứa comment AppsMFCC (Equation Editor / MathType) sang LaTeX."""
    mtef_bytes = extract_mtef_from_wmf_emf(data)
    if not mtef_bytes:
        return None
    latex = parse_mtef_to_latex(mtef_bytes)
    return latex if latex else None
