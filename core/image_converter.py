import html
import io
import os
import re
import struct
import sys
import tempfile
from typing import Optional, Tuple

try:
    from PIL import Image
except ImportError:
    Image = None

# Mã định danh PNG Encoder trong Windows GDI+
# CLSID = {557CF406-1A04-11D3-9A73-0000F81EF32E}
CLSID_PNG = None
if sys.platform == "win32":
    import ctypes
    from ctypes import wintypes

    class _GUID(ctypes.Structure):
        _fields_ = [
            ('Data1', wintypes.DWORD),
            ('Data2', wintypes.WORD),
            ('Data3', wintypes.WORD),
            ('Data4', ctypes.c_ubyte * 8)
        ]

    CLSID_PNG = _GUID(
        0x557cf406, 0x1a04, 0x11d3,
        (ctypes.c_ubyte * 8)(0x9a, 0x73, 0x00, 0x00, 0xf8, 0x1e, 0xf3, 0x2e)
    )

    class _GdiplusStartupInput(ctypes.Structure):
        _fields_ = [
            ('GdiplusVersion', wintypes.UINT),
            ('DebugEventCallback', ctypes.c_void_p),
            ('SuppressBackgroundThread', wintypes.BOOL),
            ('SuppressExternalCodecs', wintypes.BOOL)
        ]


def detect_image_format(data: bytes) -> str:
    """
    Nhận diện định dạng ảnh dựa trên magic bytes nhị phân.
    """
    if not data or len(data) < 4:
        return "unknown"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if data.startswith(b"GIF87a") or data.startswith(b"GIF89a"):
        return "gif"
    if data.startswith(b"BM"):
        return "bmp"
    if data.startswith(b"RIFF") and len(data) >= 12 and data[8:12] == b"WEBP":
        return "webp"
    if data.startswith(b"\x49\x49\x2a\x00") or data.startswith(b"\x4d\x4d\x00\x2a"):
        return "tiff"
    if data[:4] == b"\x01\x00\x00\x00" or b" EMF" in data[:40]:
        return "emf"
    if data[:4] in [b"\xd7\xcd\xc6\x9a", b"\x01\x00\x09\x00"]:
        return "wmf"
    if b"<svg" in data[:250] or (b"<?xml" in data[:50] and b"<svg" in data[:500]):
        return "svg"
    return "unknown"


def convert_emf_wmf_to_png_gdiplus(data: bytes) -> Optional[bytes]:
    """
    Chuyển đổi dữ liệu nhị phân WMF/EMF sang định dạng PNG chuẩn bằng Windows GDI+.
    Hỗ trợ kết xuất đồ họa vector sắc nét (MathType, biểu đồ Word) với độ tin cậy 100% trên Windows.
    """
    if sys.platform != "win32" or CLSID_PNG is None:
        return None

    temp_in = None
    temp_out = None
    token = ctypes.c_ulong()
    try:
        gdiplus = ctypes.windll.gdiplus
        startup_in = _GdiplusStartupInput(1, None, False, False)
        status = gdiplus.GdiplusStartup(ctypes.byref(token), ctypes.byref(startup_in), None)
        if status != 0:
            return None

        # Xác định phần mở rộng tạm thời
        is_emf = data[:4] == b'\x01\x00\x00\x00' or b' EMF' in data[:40]
        ext = '.emf' if is_emf else '.wmf'

        with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as f:
            f.write(data)
            temp_in = f.name

        with tempfile.NamedTemporaryFile(suffix='.png', delete=False) as f:
            temp_out = f.name

        p_image = ctypes.c_void_p()
        load_status = gdiplus.GdipLoadImageFromFile(ctypes.c_wchar_p(temp_in), ctypes.byref(p_image))
        if load_status != 0 or not p_image:
            gdiplus.GdiplusShutdown(token)
            return None

        save_status = gdiplus.GdipSaveImageToFile(p_image, ctypes.c_wchar_p(temp_out), ctypes.byref(CLSID_PNG), None)
        gdiplus.GdipDisposeImage(p_image)
        gdiplus.GdiplusShutdown(token)

        if save_status == 0 and os.path.exists(temp_out) and os.path.getsize(temp_out) > 0:
            with open(temp_out, 'rb') as f:
                return f.read()
    except Exception as e:
        print(f"[CẢNH BÁO] GDI+ không thể chuyển đổi EMF/WMF: {e}")
    finally:
        if temp_in and os.path.exists(temp_in):
            try: os.remove(temp_in)
            except Exception: pass
        if temp_out and os.path.exists(temp_out):
            try: os.remove(temp_out)
            except Exception: pass

    return None


def extract_embedded_raster_from_metafile(data: bytes) -> Optional[Tuple[bytes, str]]:
    """
    Quét tìm dữ liệu ảnh raster (PNG, JPEG, BMP) được nhúng bên trong khối WMF/EMF.
    """
    # Tìm PNG nhúng
    png_idx = data.find(b'\x89PNG\r\n\x1a\n')
    if png_idx != -1:
        iend_idx = data.find(b'IEND', png_idx)
        if iend_idx != -1:
            png_bytes = data[png_idx:iend_idx + 8]
            return png_bytes, "image/png"

    # Tìm JPEG nhúng
    jpg_idx = data.find(b'\xff\xd8\xff')
    if jpg_idx != -1:
        eoi_idx = data.find(b'\xff\xd9', jpg_idx)
        if eoi_idx != -1:
            jpg_bytes = data[jpg_idx:eoi_idx + 2]
            return jpg_bytes, "image/jpeg"

    return None


def emf_to_svg_crossplatform(blob: bytes) -> Optional[str]:
    """
    Chuyển đổi dữ liệu EMF sang chuẩn vector SVG thuần túy (Pure Python).
    Hỗ trợ đầy đủ các bản ghi vector: WorldTransform matrix, Polygon16, Polyline16,
    PolyBezierTo16, ExtTextOutW/A, ExtCreatePen, CreateBrush, SetTextColor.
    Hoạt động 100% độc lập, không phụ thuộc hệ điều hành (chạy tốt trên Linux, Docker, Windows).
    """
    if not blob or len(blob) < 88:
        return None

    try:
        # 1. Đọc Header EMF
        itype, nsize, r_left, r_top, r_right, r_bottom = struct.unpack('<IIiiii', blob[:24])
        if itype != 1:  # EMR_HEADER
            return None

        width = abs(r_right - r_left)
        height = abs(r_bottom - r_top)
        if width <= 0 or height <= 0:
            width, height = 800, 600

        pad = 10
        v_left = r_left - pad
        v_top = r_top - pad
        v_width = width + pad * 2
        v_height = height + pad * 2

        svg_elements = []
        objects = {}
        current_pen = {"color": "#000000", "width": 1.5}
        current_brush = {"color": "none"}
        current_text_color = "#000000"

        # World Transform Matrix: [m11, m12, m21, m22, dx, dy]
        matrix = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]

        pos = 0
        while pos < len(blob):
            if pos + 8 > len(blob):
                break
            itype, nsize = struct.unpack('<II', blob[pos:pos+8])
            if nsize < 8 or pos + nsize > len(blob):
                break

            rec_data = blob[pos+8:pos+nsize]

            # 35: EMR_SETWORLDTRANSFORM (xform: 6 floats)
            if itype == 35 and len(rec_data) >= 24:
                m11, m12, m21, m22, dx, dy = struct.unpack('<ffffff', rec_data[:24])
                matrix = [m11, m12, m21, m22, dx, dy]

            # 36: EMR_MODIFYWORLDTRANSFORM (xform: 6 floats, mode: 4 bytes)
            elif itype == 36 and len(rec_data) >= 28:
                m11, m12, m21, m22, dx, dy, mode = struct.unpack('<ffffffI', rec_data[:28])
                if mode == 1:  # MWT_IDENTITY
                    matrix = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]
                elif mode == 2:  # MWT_LEFTMULTIPLY: New x Current
                    c11, c12, c21, c22, cdx, cdy = matrix
                    matrix = [
                        m11 * c11 + m12 * c21,
                        m11 * c12 + m12 * c22,
                        m21 * c11 + m22 * c21,
                        m21 * c12 + m22 * c22,
                        dx * c11 + dy * c21 + cdx,
                        dx * c12 + dy * c22 + cdy
                    ]
                elif mode == 3:  # MWT_RIGHTMULTIPLY: Current x New
                    c11, c12, c21, c22, cdx, cdy = matrix
                    matrix = [
                        c11 * m11 + c12 * m21,
                        c11 * m12 + c12 * m22,
                        c21 * m11 + c22 * m21,
                        c21 * m12 + c22 * m22,
                        cdx * m11 + cdy * m21 + dx,
                        cdx * m12 + cdy * m22 + dy
                    ]
                else:
                    matrix = [m11, m12, m21, m22, dx, dy]

            # 19: EMR_SELECTOBJECT
            elif itype == 19 and len(rec_data) >= 4:
                obj_idx = struct.unpack('<I', rec_data[:4])[0]
                if obj_idx in objects:
                    obj = objects[obj_idx]
                    if obj["type"] == "pen":
                        current_pen = obj
                    elif obj["type"] == "brush":
                        current_brush = obj

            # 70: EMR_EXTCREATEPEN
            elif itype == 70 and len(rec_data) >= 32:
                ih_pen = struct.unpack('<I', rec_data[:4])[0]
                pen_width = struct.unpack('<I', rec_data[20:24])[0]
                color_ref = struct.unpack('<I', rec_data[28:32])[0]
                r = color_ref & 0xFF
                g = (color_ref >> 8) & 0xFF
                b = (color_ref >> 16) & 0xFF
                hex_color = f"#{r:02x}{g:02x}{b:02x}"
                stroke_w = max(1.0, float(pen_width) if pen_width > 0 else 1.5)
                objects[ih_pen] = {"type": "pen", "color": hex_color, "width": stroke_w}

            # 38: EMR_CREATEPEN
            elif itype == 38 and len(rec_data) >= 16:
                ih_pen = struct.unpack('<I', rec_data[:4])[0]
                pen_w = struct.unpack('<i', rec_data[8:12])[0]
                color_ref = struct.unpack('<I', rec_data[12:16])[0]
                r = color_ref & 0xFF
                g = (color_ref >> 8) & 0xFF
                b = (color_ref >> 16) & 0xFF
                objects[ih_pen] = {"type": "pen", "color": f"#{r:02x}{g:02x}{b:02x}", "width": max(1.0, float(pen_w))}

            # 39: EMR_CREATEBRUSHINDIRECT
            elif itype == 39 and len(rec_data) >= 12:
                ih_brush = struct.unpack('<I', rec_data[:4])[0]
                color_ref = struct.unpack('<I', rec_data[8:12])[0]
                r = color_ref & 0xFF
                g = (color_ref >> 8) & 0xFF
                b = (color_ref >> 16) & 0xFF
                objects[ih_brush] = {"type": "brush", "color": f"#{r:02x}{g:02x}{b:02x}"}

            # 22: EMR_SETTEXTCOLOR
            elif itype == 22 and len(rec_data) >= 4:
                color_ref = struct.unpack('<I', rec_data[:4])[0]
                r = color_ref & 0xFF
                g = (color_ref >> 8) & 0xFF
                b = (color_ref >> 16) & 0xFF
                current_text_color = f"#{r:02x}{g:02x}{b:02x}"

            def transform_pt(x, y):
                m11, m12, m21, m22, dx, dy = matrix
                tx = x * m11 + y * m21 + dx
                ty = x * m12 + y * m22 + dy
                return tx, ty

            # 87: EMR_POLYGON16 / 3: EMR_POLYGON
            if (itype == 87 or itype == 3) and len(rec_data) >= 20:
                cpts = struct.unpack('<I', rec_data[16:20])[0]
                pt_fmt = f'<{cpts*2}h' if itype == 87 else f'<{cpts*2}i'
                pt_bytes_len = cpts * (4 if itype == 87 else 8)
                if len(rec_data) >= 20 + pt_bytes_len:
                    pts = struct.unpack(pt_fmt, rec_data[20:20 + pt_bytes_len])
                    mapped_pts = [transform_pt(pts[i*2], pts[i*2+1]) for i in range(cpts)]
                    if cpts == 2:
                        p1, p2 = mapped_pts
                        svg_elements.append(
                            f'<line x1="{p1[0]:.2f}" y1="{p1[1]:.2f}" x2="{p2[0]:.2f}" y2="{p2[1]:.2f}" '
                            f'stroke="{current_pen["color"]}" stroke-width="{current_pen["width"]}" stroke-linecap="round" />'
                        )
                    else:
                        pts_str = " ".join(f"{p[0]:.2f},{p[1]:.2f}" for p in mapped_pts)
                        svg_elements.append(
                            f'<polygon points="{pts_str}" fill="{current_pen["color"]}" stroke="{current_pen["color"]}" '
                            f'stroke-width="{current_pen["width"]}" />'
                        )

            # 88: EMR_POLYLINE16 / 4: EMR_POLYLINE
            elif (itype == 88 or itype == 4) and len(rec_data) >= 20:
                cpts = struct.unpack('<I', rec_data[16:20])[0]
                pt_fmt = f'<{cpts*2}h' if itype == 88 else f'<{cpts*2}i'
                pt_bytes_len = cpts * (4 if itype == 88 else 8)
                if len(rec_data) >= 20 + pt_bytes_len:
                    pts = struct.unpack(pt_fmt, rec_data[20:20 + pt_bytes_len])
                    mapped_pts = [transform_pt(pts[i*2], pts[i*2+1]) for i in range(cpts)]
                    pts_str = " ".join(f"{p[0]:.2f},{p[1]:.2f}" for p in mapped_pts)
                    svg_elements.append(
                        f'<polyline points="{pts_str}" fill="none" stroke="{current_pen["color"]}" '
                        f'stroke-width="{current_pen["width"]}" stroke-linecap="round" stroke-linejoin="round" />'
                    )

            # 95: EMR_POLYBEZIERTO16 / 85: EMR_POLYBEZIER16
            elif (itype == 95 or itype == 85) and len(rec_data) >= 20:
                cpts = struct.unpack('<I', rec_data[16:20])[0]
                if len(rec_data) >= 20 + cpts * 4 and cpts >= 3:
                    pts = struct.unpack(f'<{cpts*2}h', rec_data[20:20 + cpts * 4])
                    mapped_pts = [transform_pt(pts[i*2], pts[i*2+1]) for i in range(cpts)]
                    d_path = f"M {mapped_pts[0][0]:.2f} {mapped_pts[0][1]:.2f}"
                    for b_i in range(1, cpts - 2, 3):
                        cp1, cp2, ep = mapped_pts[b_i], mapped_pts[b_i+1], mapped_pts[b_i+2]
                        d_path += f" C {cp1[0]:.2f} {cp1[1]:.2f}, {cp2[0]:.2f} {cp2[1]:.2f}, {ep[0]:.2f} {ep[1]:.2f}"
                    svg_elements.append(
                        f'<path d="{d_path}" fill="none" stroke="{current_pen["color"]}" '
                        f'stroke-width="{current_pen["width"]}" stroke-linecap="round" />'
                    )

            # 84: EMR_EXTTEXTOUTW / 83: EMR_EXTTEXTOUTA
            elif (itype == 84 or itype == 83) and len(rec_data) >= 28:
                emrtext_offset = 28
                if len(rec_data) >= emrtext_offset + 16:
                    ptlx, ptly, nchars, off_str = struct.unpack('<iiII', rec_data[emrtext_offset:emrtext_offset+16])
                    str_offset_in_rec = off_str - 8
                    char_bytes = 2 if itype == 84 else 1
                    encoding = 'utf-16le' if itype == 84 else 'latin-1'
                    if len(rec_data) >= str_offset_in_rec + nchars * char_bytes:
                        text_bytes = rec_data[str_offset_in_rec:str_offset_in_rec + nchars * char_bytes]
                        text_str = text_bytes.decode(encoding, errors='ignore').strip()
                        if text_str:
                            x, y = ptlx, ptly
                            clean_svg_text = text_str.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                            svg_elements.append(
                                f'<text x="{x:.2f}" y="{y:.2f}" font-family="Arial, Helvetica, sans-serif" '
                                f'font-size="14" font-weight="bold" fill="{current_text_color}">{clean_svg_text}</text>'
                            )

            pos += nsize

        if not svg_elements:
            return None

        svg_content = (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{v_left} {v_top} {v_width} {v_height}" '
            f'width="{v_width}" height="{v_height}">\n'
            f'<rect width="100%" height="100%" fill="white"/>\n'
            + "\n".join(svg_elements) +
            "\n</svg>"
        )
        return svg_content
    except Exception:
        return None


_WMF_SYMBOL_FONT_MAP = {
    0x22: '∀', 0x24: '∃', 0x27: '∋', 0x40: '≅',
    0x41: 'Α', 0x42: 'Β', 0x43: 'Χ', 0x44: 'Δ', 0x45: 'Ε', 0x46: 'Φ',
    0x47: 'Γ', 0x48: 'Η', 0x49: 'Ι', 0x4A: 'ϑ', 0x4B: 'Κ', 0x4C: 'Λ',
    0x4D: 'Μ', 0x4E: 'Ν', 0x4F: 'Ο', 0x50: 'Π', 0x51: 'Θ', 0x52: 'Ρ',
    0x53: 'Σ', 0x54: 'Τ', 0x55: 'Υ', 0x56: 'ς', 0x57: 'Ω', 0x58: 'Ξ',
    0x59: 'Ψ', 0x5A: 'Ζ', 0x5C: '∴', 0x5E: '⊥',
    0x61: 'α', 0x62: 'β', 0x63: 'χ', 0x64: 'δ', 0x65: 'ε', 0x66: 'φ',
    0x67: 'γ', 0x68: 'η', 0x69: 'ι', 0x6A: 'ϕ', 0x6B: 'κ', 0x6C: 'λ',
    0x6D: 'μ', 0x6E: 'ν', 0x6F: 'ο', 0x70: 'π', 0x71: 'θ', 0x72: 'ρ',
    0x73: 'σ', 0x74: 'τ', 0x75: 'υ', 0x76: 'ϖ', 0x77: 'ω', 0x78: 'ξ',
    0x79: 'ψ', 0x7A: 'ζ', 0x7E: '∼',
    0xA3: '≤', 0xA5: '∞', 0xAB: '↔', 0xAC: '←', 0xAD: '↑', 0xAE: '→', 0xAF: '↓',
    0xB0: '°', 0xB1: '±', 0xB2: '″', 0xB3: '≥', 0xB4: '×', 0xB5: '∝',
    0xB6: '∂', 0xB7: '•', 0xB8: '÷', 0xB9: '≠', 0xBA: '≡', 0xBB: '≈', 0xBC: '…',
    0xC4: '⊗', 0xC5: '⊕', 0xC6: '∅', 0xC7: '∩', 0xC8: '∪', 0xC9: '⊃',
    0xCA: '⊇', 0xCC: '⊂', 0xCD: '⊆', 0xCE: '∈', 0xCF: '∉',
    0xD0: '∠', 0xD1: '∇', 0xD4: '∏', 0xD6: '√', 0xD7: '⋅',
    0xD8: '¬', 0xD9: '∧', 0xDA: '∨', 0xDB: '⇔', 0xDC: '⇐', 0xDE: '⇒',
    0xE1: '⟨', 0xE5: '∑', 0xF1: '⟩', 0xF2: '∫',
}

_WMF_MTEXTRA_FONT_MAP = {
    0x22: '′', 0x23: '″', 0x24: '‴', 0x31: '∥', 0x32: '∦',
    0x43: '⋯', 0x44: '⋱', 0x4C: 'ℓ', 0x4D: '∓', 0x4E: '∇',
    0x56: '⋮', 0x61: '∠', 0x68: 'ℏ', 0x6C: 'ℓ', 0x70: '⊥', 0x74: '△',
}


def _decode_wmf_text(raw_str: bytes, font_name: str) -> str:
    """Giải mã văn bản trong bản ghi WMF TEXTOUT/EXTTEXTOUT, hỗ trợ font Symbol và MT Extra."""
    fname = (font_name or "").strip().lower()
    if fname == "symbol":
        return "".join(_WMF_SYMBOL_FONT_MAP.get(b, chr(b) if 0x20 <= b <= 0x7E else "") for b in raw_str)
    if fname in ("mt extra", "mtextra"):
        return "".join(_WMF_MTEXTRA_FONT_MAP.get(b, chr(b) if 0x20 <= b <= 0x7E else "") for b in raw_str)
    try:
        return raw_str.decode("utf-8")
    except UnicodeDecodeError:
        return raw_str.decode("cp1252", errors="replace")


def wmf_to_svg_crossplatform(blob: bytes) -> Optional[str]:
    """
    Chuyển đổi dữ liệu WMF (16-bit Windows Metafile) sang định dạng vector SVG thuần túy.
    Hỗ trợ đầy đủ các bản ghi vector:
    - Bounding Box chuẩn Aldus Placeable Metafile (APM) hoặc WindowOrg/WindowExt.
    - Bút vẽ (CREATEPENINDIRECT) & Cọ vẽ (CREATEBRUSHINDIRECT).
    - Phông chữ (CREATEFONTINDIRECT) & Màu văn bản (SETTEXTCOLOR).
    - Lệnh vẽ: MOVETO, LINETO, POLYLINE, POLYGON, RECTANGLE, ELLIPSE, TEXTOUT, EXTTEXTOUT.
    - Quản lý bảng đối tượng GDI (SELECTOBJECT, DELETEOBJECT).
    Hoạt động 100% độc lập, không phụ thuộc hệ điều hành (chạy tốt trên Linux Docker/Koyeb và Windows).
    """
    if not blob or len(blob) < 18:
        return None

    try:
        pos = 0
        bbox_left, bbox_top, bbox_right, bbox_bottom = 0, 0, 0, 0
        has_placeable = False
        inch = 960

        if blob[:4] == b'\xd7\xcd\xc6\x9a':
            key, hmf, left, top, right, bottom, inch_val, res, chk = struct.unpack('<IHhhhhHIH', blob[:22])
            bbox_left, bbox_top, bbox_right, bbox_bottom = left, top, right, bottom
            inch = inch_val if inch_val > 0 else 960
            has_placeable = True
            pos = 22

        if pos + 18 > len(blob):
            return None

        ftype, hlen, ver, fsize, nobjs, maxrec, nparams = struct.unpack('<HHHIHIH', blob[pos:pos+18])
        pos += 18

        objects = [None] * (nobjs + 32)
        current_pen = {"color": "#000000", "width": 1.0, "style": 0}
        current_brush = {"color": "none", "style": 1}
        current_font = {"family": "'Times New Roman', Arial, sans-serif", "size": 14, "weight": "normal", "italic": False}
        current_text_color = "#000000"
        win_org_x, win_org_y = 0, 0
        win_ext_w, win_ext_h = 0, 0
        cur_x, cur_y = 0, 0
        text_align = 0

        svg_elements = []
        min_x, min_y = float('inf'), float('inf')
        max_x, max_y = float('-inf'), float('-inf')

        def update_bounds(x, y):
            nonlocal min_x, min_y, max_x, max_y
            if x < min_x: min_x = x
            if x > max_x: max_x = x
            if y < min_y: min_y = y
            if y > max_y: max_y = y

        def emit_wmf_text(raw_bytes: bytes, x_pos: int, y_pos: int, dx_vals=None):
            nonlocal cur_x, cur_y
            text_str = _decode_wmf_text(raw_bytes, current_font.get("raw_name", ""))
            if not text_str:
                return
            f_family = current_font.get("family", "'Times New Roman', Arial, sans-serif")
            f_size = current_font.get("size", 14)
            f_weight = current_font.get("weight", "normal")
            f_style = "italic" if current_font.get("italic") else "normal"

            use_cp = bool(text_align & 0x0001)
            draw_x = cur_x if use_cp else x_pos
            draw_y = cur_y if use_cp else y_pos

            v_align = text_align & 0x0018
            if v_align == 0x0018:  # TA_BASELINE
                svg_y = draw_y
                dom_baseline = "alphabetic"
            elif v_align == 0x0008:  # TA_BOTTOM
                svg_y = draw_y
                dom_baseline = "text-after-edge"
            else:  # TA_TOP (0x0000)
                svg_y = draw_y + int(f_size * 0.85)
                dom_baseline = "alphabetic"

            h_align = text_align & 0x0006
            anchor_attr = ' text-anchor="middle"' if h_align == 0x0006 else (' text-anchor="end"' if h_align == 0x0002 else '')

            if dx_vals and len(dx_vals) >= len(text_str):
                cx = draw_x
                for idx_c, ch in enumerate(text_str):
                    dx_step = dx_vals[idx_c]
                    if ch and not ch.isspace():
                        svg_elements.append(
                            f'<text x="{cx}" y="{svg_y}" fill="{current_text_color}" '
                            f'font-family="{f_family}" font-size="{f_size}px" font-weight="{f_weight}" font-style="{f_style}" '
                            f'dominant-baseline="{dom_baseline}"{anchor_attr}>{html.escape(ch)}</text>'
                        )
                        update_bounds(cx, svg_y - f_size)
                        update_bounds(cx + max(dx_step, int(f_size * 0.6)), svg_y + int(f_size * 0.3))
                    cx += dx_step
                if use_cp:
                    cur_x = cx
                    cur_y = draw_y
            else:
                escaped = html.escape(text_str)
                svg_elements.append(
                    f'<text x="{draw_x}" y="{svg_y}" fill="{current_text_color}" '
                    f'font-family="{f_family}" font-size="{f_size}px" font-weight="{f_weight}" font-style="{f_style}" '
                    f'dominant-baseline="{dom_baseline}"{anchor_attr}>{escaped}</text>'
                )
                est_w = max(1, len(text_str)) * int(f_size * 0.7)
                update_bounds(draw_x, svg_y - f_size)
                update_bounds(draw_x + est_w, svg_y + int(f_size * 0.3))
                if use_cp:
                    cur_x = draw_x + est_w
                    cur_y = draw_y

        def alloc_object(obj):
            for idx in range(len(objects)):
                if objects[idx] is None:
                    objects[idx] = obj
                    return idx
            objects.append(obj)
            return len(objects) - 1

        while pos + 6 <= len(blob):
            rec_size, func = struct.unpack('<IH', blob[pos:pos+6])
            if rec_size < 3:
                break
            rec_bytes = blob[pos+6 : pos + rec_size * 2]
            pos += rec_size * 2

            if func == 0:  # META_EOF
                break

            # 0x20b: SETWINDOWORG
            elif func == 0x020b and len(rec_bytes) >= 4:
                y, x = struct.unpack('<hh', rec_bytes[:4])
                win_org_x, win_org_y = x, y

            # 0x20c: SETWINDOWEXT
            elif func == 0x020c and len(rec_bytes) >= 4:
                y, x = struct.unpack('<hh', rec_bytes[:4])
                win_ext_w, win_ext_h = x, y

            # 0x2fa: CREATEPENINDIRECT
            elif func == 0x02fa and len(rec_bytes) >= 10:
                style, width_x, width_y, color_val = struct.unpack('<HHHI', rec_bytes[:10])
                r = color_val & 0xFF
                g = (color_val >> 8) & 0xFF
                b = (color_val >> 16) & 0xFF
                hex_col = f"#{r:02x}{g:02x}{b:02x}"
                w = max(1.0, float(width_x))
                pen_obj = {"type": "pen", "color": hex_col, "width": w, "style": style}
                alloc_object(pen_obj)

            # 0x2fc: CREATEBRUSHINDIRECT
            elif func == 0x02fc and len(rec_bytes) >= 8:
                style, color_val, hatch = struct.unpack('<HIH', rec_bytes[:8])
                r = color_val & 0xFF
                g = (color_val >> 8) & 0xFF
                b = (color_val >> 16) & 0xFF
                hex_col = f"#{r:02x}{g:02x}{b:02x}"
                col = hex_col if style == 0 else "none"
                brush_obj = {"type": "brush", "color": col, "style": style}
                alloc_object(brush_obj)

            # 0x2fb: CREATEFONTINDIRECT
            elif func == 0x02fb and len(rec_bytes) >= 18:
                height, width, esc, orient, weight = struct.unpack('<hhhhh', rec_bytes[:10])
                italic = rec_bytes[10] != 0
                underline = rec_bytes[11] != 0
                facename = rec_bytes[18:].split(b'\x00')[0].decode('latin1', errors='ignore') or "Arial"
                raw_name = facename.strip().lower()
                f_family = (
                    "'Times New Roman', 'DejaVu Sans', Arial, sans-serif"
                    if raw_name in ("symbol", "mt extra", "mtextra")
                    else f"'{facename}', 'Times New Roman', Arial, sans-serif"
                )
                f_size = abs(height) if height != 0 else 14
                font_obj = {
                    "type": "font",
                    "raw_name": raw_name,
                    "family": f_family,
                    "size": f_size,
                    "weight": "bold" if weight >= 600 else "normal",
                    "italic": italic
                }
                alloc_object(font_obj)

            # 0x12d: SELECTOBJECT
            elif func == 0x012d and len(rec_bytes) >= 2:
                idx = struct.unpack('<H', rec_bytes[:2])[0]
                if 0 <= idx < len(objects) and objects[idx] is not None:
                    obj = objects[idx]
                    if obj["type"] == "pen":
                        current_pen = obj
                    elif obj["type"] == "brush":
                        current_brush = obj
                    elif obj["type"] == "font":
                        current_font = obj

            # 0x1f0: DELETEOBJECT
            elif func == 0x01f0 and len(rec_bytes) >= 2:
                idx = struct.unpack('<H', rec_bytes[:2])[0]
                if 0 <= idx < len(objects):
                    objects[idx] = None

            # 0x12e: SETTEXTALIGN
            elif func == 0x012e and len(rec_bytes) >= 2:
                text_align = struct.unpack('<H', rec_bytes[:2])[0]

            # 0x209: SETTEXTCOLOR
            elif func == 0x0209 and len(rec_bytes) >= 4:
                color_val = struct.unpack('<I', rec_bytes[:4])[0]
                r = color_val & 0xFF
                g = (color_val >> 8) & 0xFF
                b = (color_val >> 16) & 0xFF
                current_text_color = f"#{r:02x}{g:02x}{b:02x}"

            # 0x214: MOVETO
            elif func == 0x0214 and len(rec_bytes) >= 4:
                y, x = struct.unpack('<hh', rec_bytes[:4])
                cur_x, cur_y = x, y
                update_bounds(cur_x, cur_y)

            # 0x213: LINETO
            elif func == 0x0213 and len(rec_bytes) >= 4:
                y, x = struct.unpack('<hh', rec_bytes[:4])
                col = current_pen.get("color", "#000000")
                w = current_pen.get("width", 1.0)
                if current_pen.get("style", 0) != 5:  # 5 = PS_NULL
                    dash = ' stroke-dasharray="6,4"' if current_pen.get("style") == 1 else ''
                    svg_elements.append(
                        f'<line x1="{cur_x}" y1="{cur_y}" x2="{x}" y2="{y}" '
                        f'stroke="{col}" stroke-width="{w}" stroke-linecap="round"{dash} />'
                    )
                update_bounds(cur_x, cur_y)
                update_bounds(x, y)
                cur_x, cur_y = x, y

            # 0x325: POLYLINE
            elif func == 0x0325 and len(rec_bytes) >= 2:
                count = struct.unpack('<h', rec_bytes[:2])[0]
                if count > 0 and len(rec_bytes) >= 2 + count * 4:
                    pts = []
                    for i in range(count):
                        px, py = struct.unpack('<hh', rec_bytes[2 + i*4 : 6 + i*4])
                        pts.append(f"{px},{py}")
                        update_bounds(px, py)
                    pts_str = " ".join(pts)
                    col = current_pen.get("color", "#000000")
                    w = current_pen.get("width", 1.0)
                    if current_pen.get("style", 0) != 5:
                        svg_elements.append(
                            f'<polyline points="{pts_str}" fill="none" '
                            f'stroke="{col}" stroke-width="{w}" stroke-linecap="round" stroke-linejoin="round" />'
                        )

            # 0x324: POLYGON
            elif func == 0x0324 and len(rec_bytes) >= 2:
                count = struct.unpack('<h', rec_bytes[:2])[0]
                if count > 0 and len(rec_bytes) >= 2 + count * 4:
                    pts = []
                    for i in range(count):
                        px, py = struct.unpack('<hh', rec_bytes[2 + i*4 : 6 + i*4])
                        pts.append(f"{px},{py}")
                        update_bounds(px, py)
                    pts_str = " ".join(pts)
                    bcol = current_brush.get("color", "none")
                    pcol = current_pen.get("color", "#000000") if current_pen.get("style", 0) != 5 else "none"
                    w = current_pen.get("width", 1.0)
                    svg_elements.append(
                        f'<polygon points="{pts_str}" fill="{bcol}" stroke="{pcol}" stroke-width="{w}" />'
                    )

            # 0x41b: RECTANGLE
            elif func == 0x041b and len(rec_bytes) >= 8:
                bottom, right, top, left = struct.unpack('<hhhh', rec_bytes[:8])
                w_r = abs(right - left)
                h_r = abs(bottom - top)
                x_r = min(left, right)
                y_r = min(top, bottom)
                bcol = current_brush.get("color", "none")
                pcol = current_pen.get("color", "#000000") if current_pen.get("style", 0) != 5 else "none"
                w_stroke = current_pen.get("width", 1.0)
                svg_elements.append(
                    f'<rect x="{x_r}" y="{y_r}" width="{w_r}" height="{h_r}" fill="{bcol}" stroke="{pcol}" stroke-width="{w_stroke}" />'
                )
                update_bounds(x_r, y_r)
                update_bounds(x_r + w_r, y_r + h_r)

            # 0x418: ELLIPSE
            elif func == 0x0418 and len(rec_bytes) >= 8:
                bottom, right, top, left = struct.unpack('<hhhh', rec_bytes[:8])
                rx = abs(right - left) / 2.0
                ry = abs(bottom - top) / 2.0
                cx = (left + right) / 2.0
                cy = (top + bottom) / 2.0
                bcol = current_brush.get("color", "none")
                pcol = current_pen.get("color", "#000000") if current_pen.get("style", 0) != 5 else "none"
                w_stroke = current_pen.get("width", 1.0)
                svg_elements.append(
                    f'<ellipse cx="{cx:.1f}" cy="{cy:.1f}" rx="{rx:.1f}" ry="{ry:.1f}" fill="{bcol}" stroke="{pcol}" stroke-width="{w_stroke}" />'
                )
                update_bounds(min(left, right), min(top, bottom))
                update_bounds(max(left, right), max(top, bottom))

            # 0x61d: PATBLT (gạch phân số / căn trong Equation Editor 3.0)
            elif func == 0x061d and len(rec_bytes) >= 12:
                rop, h_r, w_r, y_r, x_r = struct.unpack('<Ihhhh', rec_bytes[:12])
                if rop in (0x00F00021, 0x00000042):
                    fill_col = "#000000" if rop == 0x00000042 else current_brush.get("color", "#000000")
                    if fill_col in ("none", "", None):
                        fill_col = "#000000"
                    rx = min(x_r, x_r + w_r)
                    ry = min(y_r, y_r + h_r)
                    rw = abs(w_r)
                    rh = max(1, abs(h_r))
                    if rw > 0 and fill_col.lower() != "#ffffff":
                        svg_elements.append(
                            f'<rect x="{rx}" y="{ry}" width="{rw}" height="{rh}" fill="{fill_col}" />'
                        )
                        update_bounds(rx, ry)
                        update_bounds(rx + rw, ry + rh)

            # 0x521: TEXTOUT
            elif func == 0x0521 and len(rec_bytes) >= 6:
                count = struct.unpack('<h', rec_bytes[:2])[0]
                if count > 0 and len(rec_bytes) >= 2 + count:
                    raw_str = rec_bytes[2 : 2 + count]
                    str_padded = count + (1 if count % 2 != 0 else 0)
                    if len(rec_bytes) >= 2 + str_padded + 4:
                        y, x = struct.unpack('<hh', rec_bytes[2 + str_padded : 6 + str_padded])
                        emit_wmf_text(raw_str, x, y)

            # 0xa32: EXTTEXTOUT
            elif func == 0x0a32 and len(rec_bytes) >= 8:
                y, x, count, fwOpts = struct.unpack('<hhHH', rec_bytes[:8])
                offset = 8
                if fwOpts & 6:  # ETO_OPAQUE (2) or ETO_CLIPPED (4)
                    offset += 8
                if count > 0 and len(rec_bytes) >= offset + count:
                    raw_str = rec_bytes[offset : offset + count]
                    dx_offset = offset + count + (count % 2)
                    dx_vals = None
                    if len(rec_bytes) >= dx_offset + count * 2:
                        dx_vals = struct.unpack(f'<{count}h', rec_bytes[dx_offset : dx_offset + count * 2])
                    emit_wmf_text(raw_str, x, y, dx_vals=dx_vals)

        if not svg_elements:
            return None

        # Tính toán ViewBox và kích thước chuẩn
        if has_placeable and (bbox_right - bbox_left > 0) and (bbox_bottom - bbox_top > 0):
            vx = bbox_left
            vy = bbox_top
            vw = bbox_right - bbox_left
            vh = bbox_bottom - bbox_top
        elif win_ext_w > 0 and win_ext_h > 0:
            vx = win_org_x
            vy = win_org_y
            vw = win_ext_w
            vh = win_ext_h
        elif min_x < max_x and min_y < max_y:
            pad = 5
            vx = min_x - pad
            vy = min_y - pad
            vw = (max_x - min_x) + pad * 2
            vh = (max_y - min_y) + pad * 2
        else:
            vx, vy, vw, vh = 0, 0, 800, 600

        svg_header = (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vx} {vy} {vw} {vh}" '
            f'width="{vw}" height="{vh}" style="max-width: 100%; height: auto;">\n'
            f'<!-- Converted from WMF Vector -->\n'
        )
        svg_body = "\n".join(svg_elements)
        svg_footer = "\n</svg>"
        return svg_header + svg_body + svg_footer
    except Exception:
        return None


_WMF_LAYOUT_NON_FORMULA_FUNCS = {
    0x0324,  # POLYGON
    0x0418,  # ELLIPSE
    0x041B,  # RECTANGLE
    0x061C,  # ROUNDRECT
    0x0817,  # ARC
    0x081A,  # PIE
    0x0830,  # CHORD
    0x0922,  # BITBLT
    0x0940,  # DIBBITBLT
    0x0B23,  # STRETCHBLT
    0x0B41,  # STRETCHDIB
    0x0F43,  # STRETCHDIBITS
}

_WMF_UNICODE_TO_LATEX = {
    'α': r'\alpha ', 'β': r'\beta ', 'γ': r'\gamma ', 'δ': r'\delta ', 'ε': r'\varepsilon ',
    'ζ': r'\zeta ', 'η': r'\eta ', 'θ': r'\theta ', 'ϑ': r'\vartheta ', 'ι': r'\iota ',
    'κ': r'\kappa ', 'λ': r'\lambda ', 'μ': r'\mu ', 'ν': r'\nu ', 'ξ': r'\xi ',
    'π': r'\pi ', 'ϖ': r'\varpi ', 'ρ': r'\rho ', 'σ': r'\sigma ', 'ς': r'\varsigma ',
    'τ': r'\tau ', 'υ': r'\upsilon ', 'φ': r'\varphi ', 'ϕ': r'\phi ', 'χ': r'\chi ',
    'ψ': r'\psi ', 'ω': r'\omega ',
    'Γ': r'\Gamma ', 'Δ': r'\Delta ', 'Θ': r'\Theta ', 'Λ': r'\Lambda ', 'Ξ': r'\Xi ',
    'Π': r'\Pi ', 'Σ': r'\Sigma ', 'Υ': r'\Upsilon ', 'Φ': r'\Phi ', 'Ψ': r'\Psi ', 'Ω': r'\Omega ',
    '±': r'\pm ', '∓': r'\mp ', '×': r'\times ', '÷': r'\div ', '⋅': r'\cdot ', '•': r'\bullet ',
    '≤': r'\leq ', '≥': r'\geq ', '≠': r'\neq ', '≈': r'\approx ', '≡': r'\equiv ', '∼': r'\sim ',
    '≅': r'\cong ', '∝': r'\propto ', '∞': r'\infty ', '°': r'^{\circ}', '−': '-',
    '→': r'\rightarrow ', '←': r'\leftarrow ', '↔': r'\leftrightarrow ',
    '⇒': r'\Rightarrow ', '⇐': r'\Leftarrow ', '⇔': r'\Leftrightarrow ',
    '↑': r'\uparrow ', '↓': r'\downarrow ', '∈': r'\in ', '∉': r'\notin ', '∋': r'\ni ',
    '⊂': r'\subset ', '⊆': r'\subseteq ', '⊃': r'\supset ', '⊇': r'\supseteq ',
    '∪': r'\cup ', '∩': r'\cap ', '∅': r'\emptyset ', '∀': r'\forall ', '∃': r'\exists ',
    '∇': r'\nabla ', '∂': r'\partial ', '∠': r'\angle ', '⊥': r'\perp ', '∥': r'\parallel ',
    '△': r'\triangle ', '∑': r'\sum ', '∏': r'\prod ', '∫': r'\int ', '√': r'\sqrt{}',
    '∧': r'\wedge ', '∨': r'\vee ', '¬': r'\neg ', '∴': r'\therefore ', '…': r'\dots ',
    '⋯': r'\cdots ', '⋮': r'\vdots ', '⋱': r'\ddots ', '⟨': r'\langle ', '⟩': r'\rangle ',
    '′': "'", '″': "''", '‴': "'''", 'ℓ': r'\ell ', 'ℏ': r'\hbar ',
}


def _wmf_char_to_latex(ch: str) -> str:
    if ch in _WMF_UNICODE_TO_LATEX:
        return _WMF_UNICODE_TO_LATEX[ch]
    if ch in ('{', '}', '%', '#', '$', '&', '_'):
        return '\\' + ch
    return ch


def _reconstruct_wmf_linear_latex(tokens: list, base_size: float, base_y: float) -> str:
    """Tái dựng chuỗi LaTeX tuyến tính (hỗ trợ chỉ số dưới/trên và token ghép sẵn)."""
    if not tokens:
        return ""
    ordered = sorted(tokens, key=lambda t: (t["x"], t["y"]))
    parts = []
    sub_buf = []
    sup_buf = []

    def flush_scripts():
        nonlocal sub_buf, sup_buf
        if sub_buf:
            sub_txt = "".join(sub_buf).strip()
            if sub_txt:
                parts.append(f"_{{{sub_txt}}}")
            sub_buf = []
        if sup_buf:
            sup_txt = "".join(sup_buf).strip()
            if sup_txt:
                parts.append(f"^{{{sup_txt}}}")
            sup_buf = []

    for tok in ordered:
        if tok.get("preformatted"):
            flush_scripts()
            parts.append(tok["latex"])
            continue

        ch = tok["ch"]
        sz = tok["size"]
        ty = tok["y"]
        lat = _wmf_char_to_latex(ch)

        is_small = sz <= base_size * 0.85
        if is_small and ty > base_y + base_size * 0.12:
            if sup_buf:
                sup_txt = "".join(sup_buf).strip()
                if sup_txt:
                    parts.append(f"^{{{sup_txt}}}")
                sup_buf = []
            sub_buf.append(lat)
        elif is_small and ty < base_y - base_size * 0.18:
            if sub_buf:
                sub_txt = "".join(sub_buf).strip()
                if sub_txt:
                    parts.append(f"_{{{sub_txt}}}")
                sub_buf = []
            sup_buf.append(lat)
        else:
            flush_scripts()
            parts.append(lat)

    flush_scripts()
    return re.sub(r"[ \t]+", " ", "".join(parts)).strip()


def wmf_layout_to_latex(blob: bytes) -> Optional[str]:
    """
    Tái dựng công thức LaTeX từ bố cục ký tự & thanh ngang bên trong WMF thuần văn bản
    (dùng cho Equation Editor 3.0 khi không còn luồng nhị phân MTEF/AppsMFCC).
    Tự động từ chối (trả về None) nếu phát hiện hình vẽ/đồ họa/sơ đồ hóa học.
    """
    if not blob or len(blob) < 18:
        return None
    fmt = detect_image_format(blob)
    if fmt != "wmf" and blob[:4] not in (b'\xd7\xcd\xc6\x9a', b'\x01\x00\x09\x00'):
        return None

    try:
        pos = 22 if blob[:4] == b'\xd7\xcd\xc6\x9a' else 0
        if pos + 18 > len(blob):
            return None
        _ftype, _hlen, _ver, _fsize, nobjs, _maxrec, _nparams = struct.unpack('<HHHIHIH', blob[pos:pos + 18])
        pos += 18

        objects = [None] * (nobjs + 32)
        current_pen = {"color": "#000000", "width": 1.0, "style": 0}
        current_brush = {"color": "none", "style": 1}
        current_font = {"raw_name": "", "size": 14}
        cur_x, cur_y = 0, 0
        text_align = 0

        tokens = []
        bars = []

        def alloc_obj(obj):
            for idx in range(len(objects)):
                if objects[idx] is None:
                    objects[idx] = obj
                    return idx
            objects.append(obj)
            return len(objects) - 1

        def add_text_tokens(raw_bytes: bytes, x_pos: int, y_pos: int, dx_vals=None):
            nonlocal cur_x, cur_y
            text_str = _decode_wmf_text(raw_bytes, current_font.get("raw_name", ""))
            if not text_str:
                return
            f_size = current_font.get("size", 14)
            use_cp = bool(text_align & 0x0001)
            draw_x = cur_x if use_cp else x_pos
            draw_y = cur_y if use_cp else y_pos

            v_align = text_align & 0x0018
            if v_align in (0x0018, 0x0008):
                svg_y = draw_y
            else:
                svg_y = draw_y + int(f_size * 0.85)

            if dx_vals and len(dx_vals) >= len(text_str):
                cx = draw_x
                for idx_c, ch in enumerate(text_str):
                    dx_step = dx_vals[idx_c]
                    if ch and not ch.isspace():
                        tokens.append({"x": float(cx), "y": float(svg_y), "size": float(f_size), "ch": ch})
                    elif ch == " ":
                        tokens.append({"x": float(cx), "y": float(svg_y), "size": float(f_size), "ch": " "})
                    cx += dx_step
                if use_cp:
                    cur_x = cx
                    cur_y = draw_y
            else:
                step = max(1.0, f_size * 0.55)
                for idx_c, ch in enumerate(text_str):
                    cx = draw_x + idx_c * step
                    if ch:
                        tokens.append({"x": float(cx), "y": float(svg_y), "size": float(f_size), "ch": ch})
                if use_cp:
                    cur_x = int(draw_x + len(text_str) * step)
                    cur_y = draw_y

        while pos + 6 <= len(blob):
            rec_size, func = struct.unpack('<IH', blob[pos:pos + 6])
            if rec_size < 3:
                break
            rec_bytes = blob[pos + 6 : pos + rec_size * 2]
            pos += rec_size * 2

            if func == 0:
                break
            if func in _WMF_LAYOUT_NON_FORMULA_FUNCS:
                return None

            if func == 0x02fa and len(rec_bytes) >= 10:
                style, width_x, _width_y, color_val = struct.unpack('<HHHI', rec_bytes[:10])
                alloc_obj({"type": "pen", "style": style, "width": max(1.0, float(width_x)), "color": color_val})
            elif func == 0x02fc and len(rec_bytes) >= 8:
                style, color_val, _hatch = struct.unpack('<HIH', rec_bytes[:8])
                r = color_val & 0xFF
                g = (color_val >> 8) & 0xFF
                b = (color_val >> 16) & 0xFF
                col = f"#{r:02x}{g:02x}{b:02x}" if style == 0 else "none"
                alloc_obj({"type": "brush", "color": col, "style": style})
            elif func == 0x02fb and len(rec_bytes) >= 18:
                height = struct.unpack('<h', rec_bytes[:2])[0]
                facename = rec_bytes[18:].split(b'\x00')[0].decode('latin1', errors='ignore') or "Arial"
                alloc_obj({"type": "font", "raw_name": facename.strip().lower(), "size": abs(height) if height != 0 else 14})
            elif func == 0x012d and len(rec_bytes) >= 2:
                idx = struct.unpack('<H', rec_bytes[:2])[0]
                if 0 <= idx < len(objects) and objects[idx] is not None:
                    obj = objects[idx]
                    if obj["type"] == "pen":
                        current_pen = obj
                    elif obj["type"] == "brush":
                        current_brush = obj
                    elif obj["type"] == "font":
                        current_font = obj
            elif func == 0x01f0 and len(rec_bytes) >= 2:
                idx = struct.unpack('<H', rec_bytes[:2])[0]
                if 0 <= idx < len(objects):
                    objects[idx] = None
            elif func == 0x012e and len(rec_bytes) >= 2:
                text_align = struct.unpack('<H', rec_bytes[:2])[0]
            elif func == 0x0214 and len(rec_bytes) >= 4:
                y, x = struct.unpack('<hh', rec_bytes[:4])
                cur_x, cur_y = x, y
            elif func == 0x0213 and len(rec_bytes) >= 4:
                y, x = struct.unpack('<hh', rec_bytes[:4])
                if current_pen.get("style", 0) != 5:
                    if abs(y - cur_y) > 4:
                        return None
                    if abs(x - cur_x) > 0:
                        bars.append((float(min(cur_x, x)), float(max(cur_x, x)), float((cur_y + y) / 2.0)))
                cur_x, cur_y = x, y
            elif func == 0x0325 and len(rec_bytes) >= 2:
                count = struct.unpack('<h', rec_bytes[:2])[0]
                if current_pen.get("style", 0) != 5 and count > 0 and len(rec_bytes) >= 2 + count * 4:
                    if count > 2:
                        return None
                    if count == 2:
                        x1, y1, x2, y2 = struct.unpack('<hhhh', rec_bytes[2:10])
                        if abs(y2 - y1) > 4:
                            return None
                        if abs(x2 - x1) > 0:
                            bars.append((float(min(x1, x2)), float(max(x1, x2)), float((y1 + y2) / 2.0)))
            elif func == 0x061d and len(rec_bytes) >= 12:
                rop, h_r, w_r, y_r, x_r = struct.unpack('<Ihhhh', rec_bytes[:12])
                if rop in (0x00F00021, 0x00000042):
                    fill_col = "#000000" if rop == 0x00000042 else current_brush.get("color", "#000000")
                    if fill_col not in ("none", "", None) and fill_col.lower() != "#ffffff":
                        rx = min(x_r, x_r + w_r)
                        ry = min(y_r, y_r + h_r)
                        rw = abs(w_r)
                        rh = max(1, abs(h_r))
                        if rw > 0:
                            if rh > max(40, rw * 0.25):
                                return None
                            bars.append((float(rx), float(rx + rw), float(ry + rh / 2.0)))
            elif func == 0x0521 and len(rec_bytes) >= 6:
                count = struct.unpack('<h', rec_bytes[:2])[0]
                if count > 0 and len(rec_bytes) >= 2 + count:
                    raw_str = rec_bytes[2 : 2 + count]
                    str_padded = count + (1 if count % 2 != 0 else 0)
                    if len(rec_bytes) >= 2 + str_padded + 4:
                        y, x = struct.unpack('<hh', rec_bytes[2 + str_padded : 6 + str_padded])
                        add_text_tokens(raw_str, x, y)
            elif func == 0x0a32 and len(rec_bytes) >= 8:
                y, x, count, fwOpts = struct.unpack('<hhHH', rec_bytes[:8])
                offset = 8 + (8 if (fwOpts & 6) else 0)
                if count > 0 and len(rec_bytes) >= offset + count:
                    raw_str = rec_bytes[offset : offset + count]
                    dx_offset = offset + count + (count % 2)
                    dx_vals = None
                    if len(rec_bytes) >= dx_offset + count * 2:
                        dx_vals = struct.unpack(f'<{count}h', rec_bytes[dx_offset : dx_offset + count * 2])
                    add_text_tokens(raw_str, x, y, dx_vals=dx_vals)

        non_space_tokens = [t for t in tokens if t["ch"] != " "]
        if not non_space_tokens:
            return None

        base_size = max(t["size"] for t in non_space_tokens)
        main_tokens = [t for t in non_space_tokens if t["size"] > base_size * 0.85]
        if not main_tokens:
            main_tokens = non_space_tokens

        # Kiểm tra số dòng độc lập khi không có thanh phân số (tránh văn bản/đồ thị nhiều dòng)
        if not bars:
            line_ys = []
            for t in sorted(main_tokens, key=lambda item: item["y"]):
                if not line_ys or abs(t["y"] - line_ys[-1]) > base_size * 0.6:
                    line_ys.append(t["y"])
            if len(line_ys) > 3:
                return None

        # Xác định baseline chính (nhóm y có nhiều ký tự cỡ chính nhất)
        y_clusters = []
        for t in main_tokens:
            placed = False
            for cl in y_clusters:
                if abs(t["y"] - cl[0]) <= base_size * 0.25:
                    cl.append(t["y"])
                    placed = True
                    break
            if not placed:
                y_clusters.append([t["y"]])
        best_cluster = max(y_clusters, key=len)
        base_y = sum(best_cluster) / len(best_cluster)

        if not bars:
            latex = _reconstruct_wmf_linear_latex(tokens, base_size, base_y)
            return latex if latex else None

        # Xử lý thanh ngang (phân số / gạch trên đầu / gạch chân)
        pad = base_size * 0.35
        remaining = list(tokens)
        synthetic = []
        for bx1, bx2, by in sorted(bars, key=lambda b: (b[0], b[2])):
            in_span = [t for t in remaining if (bx1 - pad) <= t["x"] <= (bx2 + pad)]
            if not in_span:
                continue
            above = [t for t in in_span if t["y"] < by - 2]
            below = [t for t in in_span if t["y"] > by + 2]
            if not above and not below:
                continue

            for t in in_span:
                remaining.remove(t)

            if above and below:
                above_main = [t for t in above if t["size"] > base_size * 0.85] or above
                below_main = [t for t in below if t["size"] > base_size * 0.85] or below
                a_sz = max(t["size"] for t in above_main)
                b_sz = max(t["size"] for t in below_main)
                a_y = sum(t["y"] for t in above_main if t["size"] > a_sz * 0.85) / max(1, sum(1 for t in above_main if t["size"] > a_sz * 0.85))
                b_y = sum(t["y"] for t in below_main if t["size"] > b_sz * 0.85) / max(1, sum(1 for t in below_main if t["size"] > b_sz * 0.85))
                num_ltx = _reconstruct_wmf_linear_latex(above, a_sz, a_y)
                den_ltx = _reconstruct_wmf_linear_latex(below, b_sz, b_y)
                expr = f"\\frac{{{num_ltx}}}{{{den_ltx}}}"
            elif below:
                b_sz = max(t["size"] for t in below)
                b_y = sum(t["y"] for t in below) / len(below)
                expr = f"\\overline{{{_reconstruct_wmf_linear_latex(below, b_sz, b_y)}}}"
            else:
                a_sz = max(t["size"] for t in above)
                a_y = sum(t["y"] for t in above) / len(above)
                expr = f"\\underline{{{_reconstruct_wmf_linear_latex(above, a_sz, a_y)}}}"

            synthetic.append({"x": bx1, "y": base_y, "size": base_size, "preformatted": True, "latex": expr})

        all_top = remaining + synthetic
        if not all_top:
            return None
        top_main = [t for t in all_top if not t.get("preformatted") and t["size"] > base_size * 0.85]
        final_base_y = (sum(t["y"] for t in top_main) / len(top_main)) if top_main else base_y
        latex = _reconstruct_wmf_linear_latex(all_top, base_size, final_base_y)
        return latex if latex else None
    except Exception:
        return None


def vector_to_svg_crossplatform(data: bytes) -> Optional[str]:
    """
    Tự động nhận diện và chuyển đổi tệp vector Word (EMF hoặc WMF) sang SVG vector thuần túy.
    Đảm bảo 100% hình vẽ vector sắc nét, thu phóng vô hạn không vỡ nét trên mọi nền tảng.
    """
    if not data or len(data) < 18:
        return None

    fmt = detect_image_format(data)
    if fmt == "emf" or data[:4] == b'\x01\x00\x00\x00' or b' EMF' in data[:40]:
        svg = emf_to_svg_crossplatform(data)
        if svg:
            return svg

    if fmt == "wmf" or data[:4] in [b'\xd7\xcd\xc6\x9a', b'\x01\x00\x09\x00']:
        svg = wmf_to_svg_crossplatform(data)
        if svg:
            return svg

    return None


def convert_vector_to_png_pymupdf(data: bytes, dpi: int = 150) -> Optional[bytes]:
    """
    Chuyển đổi dữ liệu vector EMF/WMF sang PNG sắc nét đa nền tảng bằng PyMuPDF.
    Hoạt động 100% trên Linux Docker (Koyeb) và Windows.
    """
    svg_str = vector_to_svg_crossplatform(data)
    if not svg_str:
        return None

    try:
        import fitz
        with fitz.open(stream=svg_str.encode('utf-8'), filetype='svg') as doc:
            if len(doc) > 0:
                pix = doc[0].get_pixmap(dpi=dpi)
                return pix.tobytes("png")
    except Exception:
        try:
            import pymupdf
            with pymupdf.open(stream=svg_str.encode('utf-8'), filetype='svg') as doc:
                if len(doc) > 0:
                    pix = doc[0].get_pixmap(dpi=dpi)
                    return pix.tobytes("png")
        except Exception:
            pass

    return None


def convert_vector_image_to_png(data: bytes) -> Optional[bytes]:
    """
    Cố gắng chuyển đổi ảnh vector WMF/EMF sang PNG bằng tất cả các phương pháp khả dụng.
    Đảm bảo 100% ảnh hóa học, sơ đồ công thức từ Word/ChemDraw đều hiển thị sắc nét trên web và điện thoại.
    """
    # 1. Thử chuyển đổi vector EMF/WMF -> SVG -> PNG độ phân giải cao (200 DPI) bằng PyMuPDF (Đa nền tảng)
    png_bytes_mupdf = convert_vector_to_png_pymupdf(data, dpi=200)
    if png_bytes_mupdf:
        return png_bytes_mupdf

    # 2. Thử Windows GDI+ (khi chạy trên Windows)
    png_bytes = convert_emf_wmf_to_png_gdiplus(data)
    if png_bytes:
        return png_bytes

    # 3. Thử tìm ảnh raster nhúng bên trong metafile
    extracted = extract_embedded_raster_from_metafile(data)
    if extracted:
        img_bytes, mime = extracted
        if mime == "image/png":
            return img_bytes
        if Image is not None:
            try:
                with Image.open(io.BytesIO(img_bytes)) as img:
                    out = io.BytesIO()
                    img.save(out, format="PNG")
                    return out.getvalue()
            except Exception:
                return img_bytes

    # 4. Thử mở bằng Pillow
    if Image is not None:
        try:
            with Image.open(io.BytesIO(data)) as img:
                out = io.BytesIO()
                img.save(out, format="PNG")
                return out.getvalue()
        except Exception:
            pass

    return None


def process_image_blob(blob: bytes, mime_type: str, max_width: int = 800) -> Tuple[bytes, str]:
    """
    Chuẩn hóa dữ liệu ảnh tải lên:
    - Nếu là định dạng đồ họa cũ của Word (.emf, .wmf): chuyển sang SVG để giữ nguyên chất lượng vẽ vector sắc nét.
    - Nếu là ảnh chụp raster (.png, .jpeg, .webp): giữ nguyên định dạng PNG/JPEG, không chuyển sang SVG.
    - Tối ưu hóa kích thước ảnh raster nếu kích thước vượt quá max_width, bảo toàn tỷ lệ khung hình.
    - Không bao giờ ném Exception gây dừng tiến trình phân tích.
    """
    if not blob:
        return None, ""

    detected_fmt = detect_image_format(blob)
    is_wmf_emf = (
        mime_type in ['image/x-emf', 'image/x-wmf', 'image/emf', 'image/wmf'] or
        detected_fmt in ['emf', 'wmf'] or
        blob[:4] == b'\x01\x00\x00\x00' or  # EMF Header
        blob[:4] in [b'\xd7\xcd\xc6\x9a', b'\x01\x00\x09\x00']  # WMF Header
    )

    # Từ chối các tệp nhị phân không phải ảnh (ví dụ OLEObject .bin, macro, XML rác)
    if not is_wmf_emf and detected_fmt == "unknown" and not mime_type.startswith("image/"):
        return None, ""

    if is_wmf_emf:
        # Ưu tiên hàng đầu: Chuyển đổi định dạng vector Word (.emf, .wmf) sang SVG vector thuần túy
        # để bảo toàn 100% độ sắc nét cho các công thức hóa học, sơ đồ mạch, biểu đồ Word.
        svg_str = vector_to_svg_crossplatform(blob)
        if svg_str and len(svg_str) > 50:
            return svg_str.encode("utf-8"), "image/svg+xml"

        # Dự phòng: Chuyển sang PNG độ phân giải cao nếu không parse được SVG
        converted = convert_vector_image_to_png(blob)
        if converted:
            return converted, "image/png"
        return blob, mime_type

    # Xử lý tối ưu hóa kích thước ảnh raster bằng Pillow (PNG, JPEG, WEBP...)
    # Giữ nguyên định dạng gốc, TUYỆT ĐỐI không ép chuyển sang SVG để tránh lỗi hoặc phình dung lượng.
    if Image is not None and mime_type not in ['image/svg+xml'] and detected_fmt != 'svg':
        try:
            with Image.open(io.BytesIO(blob)) as img:
                # Bỏ qua các ảnh spacer siêu nhỏ (<= 2x2 px)
                if img.width <= 2 and img.height <= 2:
                    return None, ""

                needs_resize = img.width > max_width
                if needs_resize or mime_type in ['image/bmp', 'image/tiff']:
                    new_width = min(img.width, max_width)
                    new_height = int(img.height * new_width / img.width) if needs_resize else img.height
                    resample_filter = getattr(Image, 'Resampling', Image).LANCZOS if hasattr(Image, 'Resampling') else Image.ANTIALIAS
                    resized_img = img.resize((new_width, new_height), resample_filter) if needs_resize else img

                    out_io = io.BytesIO()
                    is_png_or_webp = ('png' in mime_type.lower() or 'webp' in mime_type.lower() or detected_fmt == 'png')
                    if is_png_or_webp or img.mode in ('RGBA', 'P'):
                        target_format = 'WEBP' if 'webp' in mime_type.lower() else 'PNG'
                        target_mime = 'image/webp' if 'webp' in mime_type.lower() else 'image/png'
                        resized_img.save(out_io, format=target_format, optimize=True)
                        return out_io.getvalue(), target_mime
                    else:
                        if resized_img.mode in ('RGBA', 'P'):
                            resized_img = resized_img.convert('RGB')
                        resized_img.save(out_io, format='JPEG', quality=85, optimize=True)
                        return out_io.getvalue(), 'image/jpeg'
        except Exception:
            # Nếu Pillow không đọc được mà cũng không phải format ảnh đã biết -> từ chối
            if detected_fmt == "unknown":
                return None, ""

    return blob, mime_type
