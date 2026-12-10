from docx import Document
from docx.oxml import parse_xml

from core.docx_exporter import latex_to_omml
from core.docx_parser import extract_formatting_from_docx, parse_docx_to_marked_text
from core.mathml_parser import parse_omath


def test_parse_omath_bar_top_and_default():
    bar_top_xml = """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:r><m:t>A = </m:t></m:r>
        <m:bar>
            <m:barPr><m:pos m:val="top"/></m:barPr>
            <m:e><m:r><m:t>35x0</m:t></m:r></m:e>
        </m:bar>
    </m:oMath>"""
    assert parse_omath(parse_xml(bar_top_xml)) == r"A = \overline{35x0}"

    bar_default_xml = """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:bar>
            <m:e><m:r><m:t>35x0</m:t></m:r></m:e>
        </m:bar>
    </m:oMath>"""
    assert parse_omath(parse_xml(bar_default_xml)) == r"\overline{35x0}"


def test_parse_omath_bar_bottom():
    bar_bot_xml = """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:bar>
            <m:barPr><m:pos m:val="bot"/></m:barPr>
            <m:e><m:r><m:t>35x0</m:t></m:r></m:e>
        </m:bar>
    </m:oMath>"""
    assert parse_omath(parse_xml(bar_bot_xml)) == r"\underline{35x0}"


def test_parse_omath_acc_variants():
    for ch in ['\u0305', '\u0304', '\u00af', '\u203e', '\u2015']:
        xml = f"""<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
            <m:acc>
                <m:accPr><m:chr m:val="{ch}"/></m:accPr>
                <m:e><m:r><m:t>35x0</m:t></m:r></m:e>
            </m:acc>
        </m:oMath>"""
        assert parse_omath(parse_xml(xml)) == r"\overline{35x0}"

    double_xml = """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:acc>
            <m:accPr><m:chr m:val="&#x033f;"/></m:accPr>
            <m:e><m:r><m:t>a</m:t></m:r></m:e>
        </m:acc>
    </m:oMath>"""
    assert parse_omath(parse_xml(double_xml)) == r"\overline{\overline{a}}"

    tilde_xml = """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:acc>
            <m:accPr><m:chr m:val="&#x0303;"/></m:accPr>
            <m:e><m:r><m:t>x</m:t></m:r></m:e>
        </m:acc>
    </m:oMath>"""
    assert parse_omath(parse_xml(tilde_xml)) == r"\tilde{x}"


def test_parse_omath_group_chr_bar():
    top_xml = """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:groupChr>
            <m:groupChrPr><m:chr m:val="&#x203e;"/><m:pos m:val="top"/></m:groupChrPr>
            <m:e><m:r><m:t>35x0</m:t></m:r></m:e>
        </m:groupChr>
    </m:oMath>"""
    assert parse_omath(parse_xml(top_xml)) == r"\overline{35x0}"

    bot_xml = """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:groupChr>
            <m:groupChrPr><m:chr m:val="_"/><m:pos m:val="bot"/></m:groupChrPr>
            <m:e><m:r><m:t>35x0</m:t></m:r></m:e>
        </m:groupChr>
    </m:oMath>"""
    assert parse_omath(parse_xml(bot_xml)) == r"\underline{35x0}"

    bar_bot_xml = """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:groupChr>
            <m:groupChrPr><m:chr m:val="&#x2015;"/><m:pos m:val="bot"/></m:groupChrPr>
            <m:e><m:r><m:t>35x0</m:t></m:r></m:e>
        </m:groupChr>
    </m:oMath>"""
    assert parse_omath(parse_xml(bar_bot_xml)) == r"\underline{35x0}"


def test_parse_omath_border_box():
    top_only_xml = """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:borderBox>
            <m:borderBoxPr>
                <m:hideBot/>
                <m:hideLeft m:val="1"/>
                <m:hideRight m:val="true"/>
            </m:borderBoxPr>
            <m:e><m:r><m:t>35x0</m:t></m:r></m:e>
        </m:borderBox>
    </m:oMath>"""
    assert parse_omath(parse_xml(top_only_xml)) == r"\overline{35x0}"

    bot_only_xml = """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:borderBox>
            <m:borderBoxPr>
                <m:hideTop m:val="1"/>
                <m:hideLeft/>
                <m:hideRight/>
            </m:borderBoxPr>
            <m:e><m:r><m:t>35x0</m:t></m:r></m:e>
        </m:borderBox>
    </m:oMath>"""
    assert parse_omath(parse_xml(bot_only_xml)) == r"\underline{35x0}"


def test_parse_omath_combining_overline_text():
    combining_xml = """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <m:r><m:t>3\u03055\u0305x\u03050\u0305</m:t></m:r>
    </m:oMath>"""
    assert parse_omath(parse_xml(combining_xml)) == r"\overline{35x0}"


def test_roundtrip_latex_to_omml_and_parse_omath():
    omml_elem = latex_to_omml(r"\overline{35x0}")
    assert omml_elem is not None
    assert parse_omath(omml_elem) == r"\overline{35x0}"


def test_docx_overline_integration(tmp_path):
    doc = Document()
    p = doc.add_paragraph("Câu 1: Cho số tự nhiên ")
    omath = parse_xml(
        """<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
            <m:r><m:t>A = </m:t></m:r>
            <m:bar>
                <m:barPr><m:pos m:val="top"/></m:barPr>
                <m:e><m:r><m:t>35x0</m:t></m:r></m:e>
            </m:bar>
        </m:oMath>"""
    )
    p._p.append(omath)
    doc.add_paragraph("*A. x = 1")
    doc.add_paragraph("B. x = 2")
    doc.add_paragraph("C. x = 3")
    doc.add_paragraph("D. x = 4")

    docx_path = tmp_path / "overline_sample.docx"
    doc.save(str(docx_path))

    marked_text, _ = parse_docx_to_marked_text(str(docx_path))
    assert r"\overline{35x0}" in marked_text

    questions = extract_formatting_from_docx(str(docx_path))
    assert len(questions) == 1
    assert r"\overline{35x0}" in questions[0]["question"]
