# -*- coding: utf-8 -*-
"""
Kiểm thử toàn diện cho bộ giải mã công thức Equation Editor 3.0 (MTEF v3) và MathType (MTEF v5),
tích hợp đọc <w:object> trong docx_parser.py và nâng cấp WMF -> SVG cho font Symbol.
"""

import struct
import zipfile
from pathlib import Path

from docx import Document
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import qn
from docx.opc.part import Part
from docx.opc.packuri import PackURI

from core.docx_parser import extract_formatting_from_docx, parse_docx_to_marked_text
from core.image_converter import wmf_layout_to_latex, wmf_to_svg_crossplatform
from core.mtef_parser import (
    extract_mtef_from_ole,
    extract_mtef_from_wmf_emf,
    extract_ole_stream,
    ole_equation_to_latex,
    parse_mtef_to_latex,
    wmf_equation_to_latex,
)

BASE_DIR = Path(__file__).resolve().parent.parent


def _build_ole2_cfbf(stream_name: str, stream_data: bytes) -> bytes:
    """Tạo tệp nhị phân OLE2 Compound File Binary Format (512-byte sectors) hợp lệ."""
    sector_size = 512
    mini_cutoff = 4096

    def pad_sectors(raw: bytes, unit: int = sector_size) -> bytes:
        rem = len(raw) % unit
        return raw if rem == 0 else raw + b"\x00" * (unit - rem)

    # Phân bổ các sector:
    # Sector 0: FAT
    # Sector 1: Directory (4 entries x 128B = 512B)
    if len(stream_data) < mini_cutoff:
        # Mini stream: sector 2 = MiniFAT, sector 3.. = Root mini-stream data
        mini_padded = pad_sectors(stream_data, 64)
        mini_sectors_cnt = len(mini_padded) // 64
        minifat = bytearray()
        for i in range(mini_sectors_cnt):
            nxt = i + 1 if i + 1 < mini_sectors_cnt else 0xFFFFFFFE
            minifat.extend(struct.pack("<I", nxt))
        minifat_padded = pad_sectors(bytes(minifat), sector_size)
        minifat_sect_cnt = len(minifat_padded) // sector_size

        root_data_padded = pad_sectors(mini_padded, sector_size)
        root_sect_cnt = len(root_data_padded) // sector_size

        fat_entries = [
            0xFFFFFFFD,  # sect 0: FATSECT
            0xFFFFFFFE,  # sect 1: Directory
        ]
        minifat_start = 2
        for i in range(minifat_sect_cnt):
            fat_entries.append(2 + i + 1 if i + 1 < minifat_sect_cnt else 0xFFFFFFFE)
        root_start = 2 + minifat_sect_cnt
        for i in range(root_sect_cnt):
            fat_entries.append(root_start + i + 1 if i + 1 < root_sect_cnt else 0xFFFFFFFE)

        stream_start = 0
        stream_size = len(stream_data)
        root_size = len(mini_padded)
        extra_sectors = minifat_padded + root_data_padded
    else:
        stream_padded = pad_sectors(stream_data, sector_size)
        stream_sect_cnt = len(stream_padded) // sector_size
        fat_entries = [0xFFFFFFFD, 0xFFFFFFFE]
        stream_start = 2
        for i in range(stream_sect_cnt):
            fat_entries.append(stream_start + i + 1 if i + 1 < stream_sect_cnt else 0xFFFFFFFE)
        minifat_start = 0xFFFFFFFE
        root_start = 0xFFFFFFFE
        root_size = 0
        stream_size = len(stream_data)
        extra_sectors = stream_padded

    while len(fat_entries) < 128:
        fat_entries.append(0xFFFFFFFF)
    fat_sector = struct.pack("<128I", *fat_entries[:128])

    # Directory entries
    def make_dir_entry(name: str, obj_type: int, start_s: int, sz: int) -> bytes:
        entry = bytearray(128)
        raw_name = name.encode("utf-16le") + b"\x00\x00"
        entry[: len(raw_name)] = raw_name
        struct.pack_into("<H", entry, 64, len(raw_name))
        entry[66] = obj_type
        entry[67] = 1  # black
        struct.pack_into("<III", entry, 68, 0xFFFFFFFF, 0xFFFFFFFF, 1 if obj_type == 5 else 0xFFFFFFFF)
        struct.pack_into("<II", entry, 116, start_s, sz)
        return bytes(entry)

    dir_sector = (
        make_dir_entry("Root Entry", 5, root_start, root_size)
        + make_dir_entry(stream_name, 2, stream_start, stream_size)
        + b"\x00" * 256
    )

    # Header (512 bytes)
    hdr = bytearray(512)
    hdr[0:8] = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
    struct.pack_into("<HH", hdr, 24, 0x003E, 0x0003)  # minor, major v3
    struct.pack_into("<HHH", hdr, 28, 0xFFFE, 9, 6)  # little-endian, 512B, 64B
    struct.pack_into("<I", hdr, 44, 1)  # num FAT sectors
    struct.pack_into("<I", hdr, 48, 1)  # dir start = sector 1
    struct.pack_into("<I", hdr, 56, mini_cutoff)
    struct.pack_into("<I", hdr, 60, minifat_start)
    struct.pack_into("<I", hdr, 64, 1 if minifat_start < 0xFFFFFFFA else 0)
    struct.pack_into("<I", hdr, 68, 0xFFFFFFFE)
    struct.pack_into("<I", hdr, 72, 0)
    difat = [0] + [0xFFFFFFFF] * 108
    struct.pack_into("<109I", hdr, 76, *difat)

    return bytes(hdr) + fat_sector + dir_sector + extra_sectors


def _wrap_eqn_native(mtef_bytes: bytes) -> bytes:
    """Bọc khối byte MTEF trong cấu trúc EQNOLEFILEHDR (28 bytes)."""
    hdr = bytearray(28)
    struct.pack_into("<H", hdr, 0, 28)  # cbHdr
    struct.pack_into("<I", hdr, 4, 0x00020000)  # version
    struct.pack_into("<I", hdr, 8, len(mtef_bytes))  # cbObject
    return bytes(hdr) + mtef_bytes


# Helper tạo bản ghi MTEF v3 (Equation Editor 3.0)
def _v3_hdr() -> bytes:
    return bytes([3, 1, 0, 3, 0])


def _v3_tag(tag: int, opt: int = 0) -> bytes:
    return bytes([(tag & 0x0F) | ((opt & 0x0F) << 4)])


def _v3_line(body: bytes, is_null: bool = False) -> bytes:
    if is_null:
        return _v3_tag(1, 0x01)
    return _v3_tag(1, 0) + body + b"\x00"


def _v3_char(typeface: int, code: int, embell: bytes = b"") -> bytes:
    opt = 0x02 if embell else 0x00
    out = _v3_tag(2, opt) + bytes([(typeface + 128) & 0xFF]) + struct.pack("<H", code)
    if embell:
        out += embell + b"\x00"
    return out


def _v3_tmpl(selector: int, variation: int, slots_bytes: bytes) -> bytes:
    if variation >= 0x80:
        var_b = bytes([(variation & 0x7F) | 0x80, (variation >> 8) & 0xFF])
    else:
        var_b = bytes([variation])
    return _v3_tag(3, 0) + bytes([selector]) + var_b + b"\x00" + slots_bytes + b"\x00"


def test_ole2_stream_extraction_mini_and_regular():
    mtef = _v3_hdr() + _v3_line(_v3_char(3, ord("x"))) + b"\x00"
    eqn_native = _wrap_eqn_native(mtef)

    # 1. Mini stream (< 4096 bytes)
    ole_mini = _build_ole2_cfbf("Equation Native", eqn_native)
    assert extract_ole_stream(ole_mini, "Equation Native") == eqn_native
    assert extract_mtef_from_ole(ole_mini) == mtef
    assert ole_equation_to_latex(ole_mini) == "x"

    # 2. Regular stream (>= 4096 bytes)
    padded_mtef = _v3_hdr() + _v3_line(_v3_char(3, ord("y")) * 1200) + b"\x00"
    eqn_regular = _wrap_eqn_native(padded_mtef)
    assert len(eqn_regular) >= 4096
    ole_reg = _build_ole2_cfbf("Equation Native", eqn_regular)
    assert extract_ole_stream(ole_reg, "Equation Native") == eqn_regular
    res_reg = ole_equation_to_latex(ole_reg)
    assert res_reg is not None and res_reg.startswith("y" * 50)


def test_mtef_v3_fraction_root_scripts_and_greek_symbols():
    # Công thức: \frac{\sqrt[3]{x^{2}+1}}{\alpha \pm \beta} \leq \infty
    num = (
        _v3_tmpl(
            10,  # tmROOT
            1,
            _v3_line(_v3_char(3, ord("x")) + _v3_tmpl(28, 0, _v3_line(b"", is_null=True) + _v3_line(_v3_char(8, ord("2")))) + _v3_char(6, ord("+")) + _v3_char(8, ord("1")))
            + _v3_line(_v3_char(8, ord("3"))),
        )
    )
    den = _v3_char(4, ord("a")) + _v3_char(6, 0xB1) + _v3_char(4, ord("b"))
    frac = _v3_tmpl(11, 0, _v3_line(num) + _v3_line(den))
    tail = _v3_char(6, 0xA3) + _v3_char(6, 0xA5)
    mtef = _v3_hdr() + _v3_line(frac + tail) + b"\x00"

    latex = parse_mtef_to_latex(mtef)
    assert r"\frac{\sqrt[3]{x^{2}+1}}{\alpha \pm \beta}" in latex
    assert r"\leq \infty" in latex


def test_mtef_v3_integral_sum_limit_vector_and_cases():
    # Tích phân \int_{0}^{1} x dx
    integ = _v3_tmpl(
        15,  # tmINTEG
        0x03,
        _v3_line(_v3_char(3, ord("x")) + _v3_char(3, ord("d")) + _v3_char(3, ord("x")))
        + _v3_line(_v3_char(8, ord("1")))
        + _v3_line(_v3_char(8, ord("0"))),
    )
    assert parse_mtef_to_latex(_v3_hdr() + _v3_line(integ) + b"\x00") == r"\int_{0}^{1} xdx"

    # Tổng \sum_{i=1}^{n} i
    summ = _v3_tmpl(
        16,  # tmSUM
        0x03,
        _v3_line(_v3_char(3, ord("i")))
        + _v3_line(_v3_char(3, ord("n")))
        + _v3_line(_v3_char(3, ord("i")) + _v3_char(6, ord("=")) + _v3_char(8, ord("1"))),
    )
    assert parse_mtef_to_latex(_v3_hdr() + _v3_line(summ) + b"\x00") == r"\sum_{i=1}^{n} i"

    # Vector & gạch ngang đầu + FONT + SIZE v3
    font_rec = _v3_tag(8, 0) + bytes([1, 0]) + b"Times New Roman\x00"
    size_rec = _v3_tag(9, 0) + bytes([0, 128])
    vec = _v3_tmpl(31, 0x04, _v3_line(_v3_char(3, ord("A")) + _v3_char(3, ord("B"))))
    obar = _v3_tmpl(13, 0, _v3_line(_v3_char(3, ord("z"))))
    assert parse_mtef_to_latex(_v3_hdr() + font_rec + size_rec + _v3_line(vec + _v3_char(6, ord("=")) + obar) + b"\x00") == r"\overrightarrow{AB}=\overline{z}"

    # Hệ phương trình: tmBRACE (var=1: chỉ ngoặc trái) + PILE
    pile = _v3_tag(4, 0) + bytes([0, 0]) + _v3_line(_v3_char(3, ord("x")) + _v3_char(6, ord("=")) + _v3_char(8, ord("1"))) + _v3_line(_v3_char(3, ord("y")) + _v3_char(6, ord("=")) + _v3_char(8, ord("2"))) + b"\x00"
    cases = _v3_tmpl(2, 0x01, pile)
    assert parse_mtef_to_latex(_v3_hdr() + _v3_line(cases) + b"\x00") == r"\begin{cases} x=1 \\ y=2 \end{cases}"


def test_real_benchmark_docx_91_ole_equations():
    docx_path = BASE_DIR / "tests" / "benchmark" / "dataset" / "docx" / "media_1793541879976_699578c7.docx"
    with zipfile.ZipFile(docx_path) as zf:
        ole_names = sorted(n for n in zf.namelist() if n.startswith("word/embeddings/oleObject"))
        assert len(ole_names) == 91
        decoded = {}
        for name in ole_names:
            latex = ole_equation_to_latex(zf.read(name))
            assert latex, f"Giải mã thất bại: {name}"
            decoded[name] = latex

        assert decoded["word/embeddings/oleObject1.bin"] == r"\Delta"
        assert decoded["word/embeddings/oleObject42.bin"] == r"\frac{1045}{3}W"
        assert decoded["word/embeddings/oleObject54.bin"] == r"c_{H_{2}O}=4190 J/kg\cdot K"
        assert decoded["word/embeddings/oleObject91.bin"] == r"H\approx 31\%"


def _make_ole_docx_part(doc: Document, name: str, ole_bytes: bytes) -> str:
    part = Part(
        PackURI(f"/word/embeddings/{name}"),
        "application/vnd.openxmlformats-officedocument.oleObject",
        ole_bytes,
        doc.part.package,
    )
    rel = doc.part.relate_to(
        part,
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject",
    )
    return rel


def test_docx_integration_equation3_object_and_answer_marking(tmp_path):
    doc = Document()

    # Tạo 2 công thức Equation 3.0:
    # 1) Trong đề bài: x^2 + 1
    mtef_q = _v3_hdr() + _v3_line(
        _v3_char(3, ord("x"))
        + _v3_tmpl(28, 0, _v3_line(b"", is_null=True) + _v3_line(_v3_char(8, ord("2"))))
        + _v3_char(6, ord("+"))
        + _v3_char(8, ord("1"))
    ) + b"\x00"
    ole_q = _build_ole2_cfbf("Equation Native", _wrap_eqn_native(mtef_q))
    rid_q = _make_ole_docx_part(doc, "oleObject1.bin", ole_q)

    # 2) Trong đáp án A (bôi đỏ để đánh dấu đáp án đúng): \frac{1}{2}
    mtef_a = _v3_hdr() + _v3_line(_v3_tmpl(11, 0, _v3_line(_v3_char(8, ord("1"))) + _v3_line(_v3_char(8, ord("2"))))) + b"\x00"
    ole_a = _build_ole2_cfbf("Equation Native", _wrap_eqn_native(mtef_a))
    rid_a = _make_ole_docx_part(doc, "oleObject2.bin", ole_a)

    p1 = doc.add_paragraph("Câu 1: Giải phương trình ")
    obj_q = parse_xml(
        f'''<w:object xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                      xmlns:v="urn:schemas-microsoft-com:vml"
                      xmlns:o="urn:schemas-microsoft-com:office:office"
                      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
            <v:shape id="_x0000_i1025" style="width:40pt;height:15pt"><v:imagedata r:id="rIdFakeImg1"/></v:shape>
            <o:OLEObject Type="Embed" ProgID="Equation.3" ShapeID="_x0000_i1025" DrawAspect="Content" ObjectID="_1" r:id="{rid_q}"/>
        </w:object>'''
    )
    r_q = OxmlElement("w:r")
    r_q.append(obj_q)
    p1._p.append(r_q)
    p1.add_run(" = 0.")

    p_a = doc.add_paragraph("A. ")
    r_a = OxmlElement("w:r")
    rPr_a = OxmlElement("w:rPr")
    col_a = OxmlElement("w:color")
    col_a.set(qn("w:val"), "FF0000")
    rPr_a.append(col_a)
    r_a.append(rPr_a)
    obj_a = parse_xml(
        f'''<w:object xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                      xmlns:v="urn:schemas-microsoft-com:vml"
                      xmlns:o="urn:schemas-microsoft-com:office:office"
                      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
            <v:shape id="_x0000_i1026" style="width:18pt;height:24pt"><v:imagedata r:id="rIdFakeImg2"/></v:shape>
            <o:OLEObject Type="Embed" ProgID="Equation.3" ShapeID="_x0000_i1026" DrawAspect="Content" ObjectID="_2" r:id="{rid_a}"/>
        </w:object>'''
    )
    r_a.append(obj_a)
    p_a._p.append(r_a)

    doc.add_paragraph("B. 3")
    doc.add_paragraph("C. 4")
    doc.add_paragraph("D. 5")

    docx_path = tmp_path / "eq3_sample.docx"
    doc.save(str(docx_path))

    marked_text, image_mapping = parse_docx_to_marked_text(str(docx_path))
    assert r"\(x^{2}+1\)" in marked_text
    assert r"<MARK> \(\frac{1}{2}\) </MARK>" in marked_text
    assert len(image_mapping) == 0

    questions = extract_formatting_from_docx(str(docx_path))
    assert len(questions) == 1
    assert r"\(x^{2}+1\)" in questions[0]["question"]
    assert r"\(\frac{1}{2}\)" in questions[0]["options"][0]
    assert questions[0]["correct_answer"] is not None
    assert questions[0]["correct_answer"].startswith("A.")


def test_non_equation_ole_and_corrupted_ole_fallback_to_image(tmp_path):
    doc = Document()

    # Ảnh WMF nhỏ hợp lệ để làm ảnh xem trước cho fallback
    wmf_stub = (
        struct.pack("<IHhhhhHIH", 0x9AC6CDD7, 0, 0, 0, 100, 50, 960, 0, 0)
        + struct.pack("<HHHIHIH", 1, 9, 0x0300, 18, 0, 8, 0)
        + struct.pack("<IHhh", 5, 0x0214, 0, 0)
        + struct.pack("<IHhh", 5, 0x0213, 80, 40)
        + struct.pack("<IH", 3, 0)
    )
    img_part = Part(PackURI("/word/media/image1.wmf"), "image/x-wmf", wmf_stub, doc.part.package)
    img_rid = doc.part.relate_to(
        img_part,
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
    )

    # OLE không phải Equation (ChemWindow.Document) + OLE hỏng (Equation.3 nhưng bytes rác)
    rid_chem = _make_ole_docx_part(doc, "oleObjectChem.bin", _build_ole2_cfbf("Equation Native", _wrap_eqn_native(_v3_hdr() + _v3_line(_v3_char(3, ord("H"))) + b"\x00")))
    rid_bad = _make_ole_docx_part(doc, "oleObjectBad.bin", b"corrupted-not-ole2")

    p1 = doc.add_paragraph("Câu 1: Sơ đồ ")
    obj_chem = parse_xml(
        f'''<w:object xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                      xmlns:v="urn:schemas-microsoft-com:vml"
                      xmlns:o="urn:schemas-microsoft-com:office:office"
                      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
            <v:shape id="_x0000_i1030" style="width:80pt;height:40pt"><v:imagedata r:id="{img_rid}"/></v:shape>
            <o:OLEObject Type="Embed" ProgID="ChemWindow.Document" ShapeID="_x0000_i1030" DrawAspect="Content" ObjectID="_3" r:id="{rid_chem}"/>
        </w:object>'''
    )
    r1 = OxmlElement("w:r")
    r1.append(obj_chem)
    p1._p.append(r1)
    p1.add_run(" và ")

    obj_bad = parse_xml(
        f'''<w:object xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                      xmlns:v="urn:schemas-microsoft-com:vml"
                      xmlns:o="urn:schemas-microsoft-com:office:office"
                      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
            <v:shape id="_x0000_i1031" style="width:80pt;height:40pt"><v:imagedata r:id="{img_rid}"/></v:shape>
            <o:OLEObject Type="Embed" ProgID="Equation.3" ShapeID="_x0000_i1031" DrawAspect="Content" ObjectID="_4" r:id="{rid_bad}"/>
        </w:object>'''
    )
    r2 = OxmlElement("w:r")
    r2.append(obj_bad)
    p1._p.append(r2)

    doc.add_paragraph("*A. Đúng")
    doc.add_paragraph("B. Sai")
    doc.add_paragraph("C. Khác")
    doc.add_paragraph("D. Không rõ")

    docx_path = tmp_path / "ole_fallback.docx"
    doc.save(str(docx_path))

    marked_text, image_mapping = parse_docx_to_marked_text(str(docx_path))
    assert r"\(H\)" not in marked_text
    assert len(image_mapping) == 2

    questions = extract_formatting_from_docx(str(docx_path))
    assert len(questions) == 1
    assert "<img" in questions[0]["question"]


def test_wmf_to_svg_symbol_font_decoding():
    # Tạo WMF Placeable tối thiểu với CREATEFONTINDIRECT("Symbol") + SELECTOBJECT + TEXTOUT("a±b")
    def rec(func: int, payload: bytes) -> bytes:
        size_words = 3 + (len(payload) + 1) // 2
        if len(payload) % 2:
            payload += b"\x00"
        return struct.pack("<IH", size_words, func) + payload

    # CREATEFONTINDIRECT (0x02FB): height=-16, facename="Symbol\0"
    font_payload = struct.pack("<hhhhhBB6x", -16, 0, 0, 0, 400, 0, 0) + b"Symbol\x00"
    # SELECTOBJECT (0x012D): index 0
    sel_payload = struct.pack("<H", 0)
    # TEXTOUT (0x0521): count=3, text=b"a\xb1b" (α±β), padded to 4, y=20, x=10
    txt_payload = struct.pack("<h", 3) + b"a\xb1b\x00" + struct.pack("<hh", 20, 10)
    eof_rec = struct.pack("<IH", 3, 0)

    body = rec(0x02FB, font_payload) + rec(0x012D, sel_payload) + rec(0x0521, txt_payload) + eof_rec
    wmf_hdr = struct.pack("<HHHIHIH", 1, 9, 0x0300, (18 + len(body)) // 2, 1, 32, 0)
    apm_hdr = struct.pack("<IHhhhhHIH", 0x9AC6CDD7, 0, 0, 0, 200, 60, 960, 0, 0)
    svg = wmf_to_svg_crossplatform(apm_hdr + wmf_hdr + body)

    assert svg is not None
    assert "α±β" in svg
    assert "font-family=\"'Times New Roman'" in svg


def test_wmf_to_svg_updatecp_dx_and_patblt_not_blank():
    def rec(func: int, payload: bytes) -> bytes:
        size_words = 3 + (len(payload) + 1) // 2
        if len(payload) % 2:
            payload += b"\x00"
        return struct.pack("<IH", size_words, func) + payload

    font_payload = struct.pack("<hhhhhBB6x", -384, 0, 0, 0, 400, 0, 0) + b"Times New Roman\x00"
    sel_payload = struct.pack("<H", 0)
    # TA_BASELINE (0x18) | TA_UPDATECP (0x01) = 0x19
    align_payload = struct.pack("<H", 0x0019)
    # MOVETO(x=100, y=400) -> payload (y, x)
    moveto_payload = struct.pack("<hh", 400, 100)
    # EXTTEXTOUT(y=0, x=0, count=4, fwOpts=0, "CHOH", dx=[180, 190, 200, 190])
    ext_payload = (
        struct.pack("<hhHH", 0, 0, 4, 0)
        + b"CHOH"
        + struct.pack("<4h", 180, 190, 200, 190)
    )
    # PATBLT(rop=BLACKNESS 0x00000042, h=16, w=760, y=440, x=100)
    patblt_payload = struct.pack("<Ihhhh", 0x00000042, 16, 760, 440, 100)
    eof_rec = struct.pack("<IH", 3, 0)

    body = (
        rec(0x02FB, font_payload)
        + rec(0x012D, sel_payload)
        + rec(0x012E, align_payload)
        + rec(0x0214, moveto_payload)
        + rec(0x0A32, ext_payload)
        + rec(0x061D, patblt_payload)
        + eof_rec
    )
    wmf_hdr = struct.pack("<HHHIHIH", 1, 9, 0x0300, (18 + len(body)) // 2, 1, 64, 0)
    apm_hdr = struct.pack("<IHhhhhHIH", 0x9AC6CDD7, 0, 0, 0, 1472, 576, 960, 0, 0)
    svg = wmf_to_svg_crossplatform(apm_hdr + wmf_hdr + body)

    assert svg is not None
    assert 'y="0"' not in svg
    assert '<text x="100" y="400"' in svg
    assert '<text x="280" y="400"' in svg
    assert '<text x="470" y="400"' in svg
    assert '<text x="670" y="400"' in svg
    assert '<rect x="100" y="440" width="760" height="16"' in svg


def test_wmf_to_svg_ta_top_at_y_zero_shifts_inside_viewbox():
    def rec(func: int, payload: bytes) -> bytes:
        size_words = 3 + (len(payload) + 1) // 2
        if len(payload) % 2:
            payload += b"\x00"
        return struct.pack("<IH", size_words, func) + payload

    font_payload = struct.pack("<hhhhhBB6x", -200, 0, 0, 0, 400, 0, 0) + b"Times New Roman\x00"
    sel_payload = struct.pack("<H", 0)
    align_payload = struct.pack("<H", 0x0000)  # TA_TOP
    txt_payload = struct.pack("<h", 2) + b"PP" + struct.pack("<hh", 0, 0)
    eof_rec = struct.pack("<IH", 3, 0)

    body = rec(0x02FB, font_payload) + rec(0x012D, sel_payload) + rec(0x012E, align_payload) + rec(0x0521, txt_payload) + eof_rec
    wmf_hdr = struct.pack("<HHHIHIH", 1, 9, 0x0300, (18 + len(body)) // 2, 1, 32, 0)
    apm_hdr = struct.pack("<IHhhhhHIH", 0x9AC6CDD7, 0, 0, 0, 544, 416, 960, 0, 0)
    svg = wmf_to_svg_crossplatform(apm_hdr + wmf_hdr + body)

    assert svg is not None
    assert 'y="0"' not in svg
    assert 'y="170"' in svg
    assert ">PP</text>" in svg


def test_mtef_v3_font_record_does_not_collide_variable_style():
    # FONT record v3 định nghĩa tface=3 (hoặc 131) là "Symbol", không được ghi đè style fnVARIABLE=3
    font_rec = _v3_tag(8, 0) + bytes([3, 0]) + b"Symbol\x00"
    mtef = _v3_hdr() + font_rec + _v3_line(_v3_char(3, ord("C"))) + b"\x00"
    assert parse_mtef_to_latex(mtef) == "C"


def test_real_benchmark_78_appsmfcc_wmfs_to_latex():
    docx_path = BASE_DIR / "tests" / "benchmark" / "dataset" / "docx" / "media_1793541879976_699578c7.docx"
    with zipfile.ZipFile(docx_path) as zf:
        wmfs = [n for n in sorted(zf.namelist()) if n.endswith(".wmf") and b"AppsMFCC" in zf.read(n)]
        assert len(wmfs) == 78
        for name in wmfs:
            latex = wmf_equation_to_latex(zf.read(name))
            assert latex, f"AppsMFCC WMF giải mã thất bại: {name}"


def test_appsmfcc_multichunk_mtef_v3():
    mtef = _v3_hdr() + _v3_line(_v3_tmpl(11, 0, _v3_line(_v3_char(3, ord("a"))) + _v3_line(_v3_char(3, ord("b"))))) + b"\x00"
    mid = len(mtef) // 2
    c1_data, c2_data = mtef[:mid], mtef[mid:]

    def esc_rec(chunk_idx: int, chunk: bytes) -> bytes:
        hdr = b"AppsMFCC" + struct.pack("<HII", 1, len(mtef), len(chunk))
        creator = b"Design Science, Inc.\x00" if chunk_idx == 0 else b""
        payload = hdr + creator + chunk
        esc_payload = struct.pack("<HH", 0x000F, len(payload)) + payload
        if len(esc_payload) % 2:
            esc_payload += b"\x00"
        return struct.pack("<IH", 3 + len(esc_payload) // 2, 0x0626) + esc_payload

    body = esc_rec(0, c1_data) + esc_rec(1, c2_data) + struct.pack("<IH", 3, 0)
    wmf_hdr = struct.pack("<HHHIHIH", 1, 9, 0x0300, (18 + len(body)) // 2, 0, 64, 0)
    apm_hdr = struct.pack("<IHhhhhHIH", 0x9AC6CDD7, 0, 0, 0, 400, 200, 960, 0, 0)
    wmf = apm_hdr + wmf_hdr + body

    assert extract_mtef_from_wmf_emf(wmf) == mtef
    assert wmf_equation_to_latex(wmf) == r"\frac{a}{b}"


def _build_wmf_from_records(recs: list, width: int = 2400, height: int = 600) -> bytes:
    def rec(func: int, payload: bytes) -> bytes:
        size_words = 3 + (len(payload) + 1) // 2
        if len(payload) % 2:
            payload += b"\x00"
        return struct.pack("<IH", size_words, func) + payload

    body = b"".join(rec(f, p) for f, p in recs) + struct.pack("<IH", 3, 0)
    wmf_hdr = struct.pack("<HHHIHIH", 1, 9, 0x0300, (18 + len(body)) // 2, 4, 128, 0)
    apm_hdr = struct.pack("<IHhhhhHIH", 0x9AC6CDD7, 0, 0, 0, width, height, 960, 0, 0)
    return apm_hdr + wmf_hdr + body


def test_wmf_layout_to_latex_chem_formulas_fraction_and_graphic_rejection():
    # 1) C₆H₅OH (chỉ số dưới đặt trước, chữ lớn đặt sau giống WMF Equation 3.0)
    f_main = struct.pack("<hhhhhBB6x", -384, 0, 0, 0, 400, 0, 0) + b"Times New Roman\x00"
    f_sub = struct.pack("<hhhhhBB6x", -224, 0, 0, 0, 400, 0, 0) + b"Times New Roman\x00"
    wmf_phenol = _build_wmf_from_records([
        (0x02FB, f_main),
        (0x02FB, f_sub),
        (0x012E, struct.pack("<H", 0x0018)),  # TA_BASELINE
        (0x012D, struct.pack("<H", 1)),  # f_sub
        (0x0521, struct.pack("<h", 1) + b"6\x00" + struct.pack("<hh", 483, 315)),
        (0x0521, struct.pack("<h", 1) + b"5\x00" + struct.pack("<hh", 483, 736)),
        (0x012D, struct.pack("<H", 0)),  # f_main
        (0x0521, struct.pack("<h", 1) + b"C\x00" + struct.pack("<hh", 384, 52)),
        (0x0521, struct.pack("<h", 1) + b"H\x00" + struct.pack("<hh", 384, 446)),
        (0x0521, struct.pack("<h", 1) + b"O\x00" + struct.pack("<hh", 384, 858)),
        (0x0521, struct.pack("<h", 1) + b"H\x00" + struct.pack("<hh", 384, 1134)),
    ])
    assert wmf_layout_to_latex(wmf_phenol) == "C_{6}H_{5}OH"

    # 2) CH₃CH=CH₂ (kèm Symbol font '=')
    f_sym = struct.pack("<hhhhhBB6x", -384, 0, 0, 0, 400, 0, 0) + b"Symbol\x00"
    wmf_propene = _build_wmf_from_records([
        (0x02FB, f_main),
        (0x02FB, f_sub),
        (0x02FB, f_sym),
        (0x012E, struct.pack("<H", 0x0018)),
        (0x012D, struct.pack("<H", 1)),
        (0x0521, struct.pack("<h", 1) + b"3\x00" + struct.pack("<hh", 483, 600)),
        (0x0521, struct.pack("<h", 1) + b"2\x00" + struct.pack("<hh", 483, 2197)),
        (0x012D, struct.pack("<H", 0)),
        (0x0521, struct.pack("<h", 1) + b"C\x00" + struct.pack("<hh", 384, 52)),
        (0x0521, struct.pack("<h", 1) + b"H\x00" + struct.pack("<hh", 384, 310)),
        (0x0521, struct.pack("<h", 1) + b"C\x00" + struct.pack("<hh", 384, 718)),
        (0x0521, struct.pack("<h", 1) + b"H\x00" + struct.pack("<hh", 384, 976)),
        (0x0521, struct.pack("<h", 1) + b"C\x00" + struct.pack("<hh", 384, 1642)),
        (0x0521, struct.pack("<h", 1) + b"H\x00" + struct.pack("<hh", 384, 1900)),
        (0x012D, struct.pack("<H", 2)),
        (0x0521, struct.pack("<h", 1) + b"=\x00" + struct.pack("<hh", 384, 1348)),
    ])
    assert wmf_layout_to_latex(wmf_propene) == "CH_{3}CH=CH_{2}"

    # 3) Phân số (tử trên + PATBLT ngang + mẫu dưới)
    wmf_frac = _build_wmf_from_records([
        (0x02FB, f_main),
        (0x012D, struct.pack("<H", 0)),
        (0x012E, struct.pack("<H", 0x0018)),
        (0x0521, struct.pack("<h", 3) + b"a+b\x00" + struct.pack("<hh", 250, 120)),
        (0x061D, struct.pack("<Ihhhh", 0x00000042, 16, 650, 320, 100)),
        (0x0521, struct.pack("<h", 1) + b"c\x00" + struct.pack("<hh", 550, 360)),
    ])
    assert wmf_layout_to_latex(wmf_frac) == r"\frac{a+b}{c}"

    # 4) Đồ họa / sơ đồ hóa học (chứa LINETO chéo hoặc POLYGON) -> tuyệt đối trả về None
    wmf_diagram = _build_wmf_from_records([
        (0x02FB, f_main),
        (0x012D, struct.pack("<H", 0)),
        (0x0521, struct.pack("<h", 1) + b"C\x00" + struct.pack("<hh", 200, 100)),
        (0x0214, struct.pack("<hh", 200, 100)),
        (0x0213, struct.pack("<hh", 350, 250)),
    ])
    assert wmf_layout_to_latex(wmf_diagram) is None


def test_docx_pict_wmf_without_ole_converts_to_latex(tmp_path):
    doc = Document()

    f_main = struct.pack("<hhhhhBB6x", -384, 0, 0, 0, 400, 0, 0) + b"Times New Roman\x00"
    f_sub = struct.pack("<hhhhhBB6x", -224, 0, 0, 0, 400, 0, 0) + b"Times New Roman\x00"
    wmf_phenol = _build_wmf_from_records([
        (0x02FB, f_main),
        (0x02FB, f_sub),
        (0x012E, struct.pack("<H", 0x0018)),
        (0x012D, struct.pack("<H", 1)),
        (0x0521, struct.pack("<h", 1) + b"6\x00" + struct.pack("<hh", 483, 315)),
        (0x0521, struct.pack("<h", 1) + b"5\x00" + struct.pack("<hh", 483, 736)),
        (0x012D, struct.pack("<H", 0)),
        (0x0521, struct.pack("<h", 1) + b"C\x00" + struct.pack("<hh", 384, 52)),
        (0x0521, struct.pack("<h", 1) + b"H\x00" + struct.pack("<hh", 384, 446)),
        (0x0521, struct.pack("<h", 1) + b"O\x00" + struct.pack("<hh", 384, 858)),
        (0x0521, struct.pack("<h", 1) + b"H\x00" + struct.pack("<hh", 384, 1134)),
    ])
    img_part = Part(PackURI("/word/media/image1.wmf"), "image/x-wmf", wmf_phenol, doc.part.package)
    img_rid = doc.part.relate_to(
        img_part,
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image",
    )

    p1 = doc.add_paragraph("Câu 1: Công thức của phenol là ")
    pict = parse_xml(
        f'''<w:pict xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                    xmlns:v="urn:schemas-microsoft-com:vml"
                    xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
            <v:shape id="_x0000_i1040" style="width:36pt;height:14pt"><v:imagedata r:id="{img_rid}"/></v:shape>
        </w:pict>'''
    )
    r_p = OxmlElement("w:r")
    r_p.append(pict)
    p1._p.append(r_p)

    doc.add_paragraph("*A. Đúng")
    doc.add_paragraph("B. Sai")
    doc.add_paragraph("C. Khác")
    doc.add_paragraph("D. Không rõ")

    docx_path = tmp_path / "pict_wmf_only.docx"
    doc.save(str(docx_path))

    marked_text, image_mapping = parse_docx_to_marked_text(str(docx_path))
    assert r"\(C_{6}H_{5}OH\)" in marked_text
    assert len(image_mapping) == 0

    questions = extract_formatting_from_docx(str(docx_path))
    assert len(questions) == 1
    assert r"\(C_{6}H_{5}OH\)" in questions[0]["question"]
    assert "<img" not in questions[0]["question"]
