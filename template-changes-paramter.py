import logging
import re
from pathlib import Path

from docx import Document
from docx.document import Document as _Document
from docx.oxml import OxmlElement
from docx.shared import Pt, RGBColor
from docx.table import Table, _Cell
from docx.text.paragraph import Paragraph
from lxml import etree


INPUT_DOCX = "Project ID Project Name_Test Signoff Report.docx"
OUTPUT_DOCX = "Generated_Template.docx"


INSTRUCTION_PATTERNS = [
    r"rename\s+the\s+document",
    r"make\s+all\s+the\s+content\s+black",
    r"currently\s+green\s+are\s+instructions",
    r"remove\s+all\s+extra\s+blocks",
    r"replace\s+green\s+text",
    r"remove\s+all\s+green\s+instructions",
    r"remove\s+instructions",
    r"consider.*severity.*quality\s+center.*priority.*jira",
    r"[-*]\s*consider\s+['\"]severity['\"].*priority.*jira",
]

GREEN_INSTRUCTION_TEXTS = [
    "<mention purpose of this document, including scope of work accomplished>",
    "<Add link for reference documents related to your project>",
    "<List the deliverable completed to test this project>",
    "<List the items which were in scope for QA CoE testing>",
    "<List the items which were out of scope for QA CoE testing>",
    "<List out any outstanding issues for the project if any>",
    "<List comments associated to the project>",
    "<list the exit criteria evaluation by component, status and remark>",
    "<List the final defect status counts for your project>",
    "<Attach the Final execution report as reference>",
    "<Attach the final execution report as reference>",
    "<Attach the final defect summary report sheet if present as reference>",
    "<list the name/names who prepared this document>",
    "<List the name/names who prepared this document>",
    "<List stakeholders required for approval>",
]


def _clean(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "")).strip().lower()


def _cell_text(cell: _Cell) -> str:
    return " ".join((cell.text or "").split())


# ==================== SAFE TEXT MANIPULATION HELPERS ====================


def _clear_paragraph_runs(paragraph: Paragraph) -> None:
    """
    Clear all runs in a paragraph while preserving the paragraph object.
    Does NOT delete the paragraph itself.
    """
    for run in paragraph.runs:
        run_element = run._element
        parent = run_element.getparent()
        if parent is not None:
            parent.remove(run_element)


def _set_run_text(run, text: str) -> None:
    """
    Set the text of a single run safely.
    """
    run.text = text


def _replace_text_in_paragraph(paragraph: Paragraph, old: str, new: str) -> bool:
    """
    Replace text in a paragraph by manipulating runs safely.
    
    If the old text spans multiple runs, merge them, perform replacement,
    then redistribute without destroying the paragraph.
    """
    full_text = paragraph.text
    if old not in full_text:
        return False

    # Handle simple case: only one run
    if len(paragraph.runs) == 1:
        _set_run_text(paragraph.runs[0], full_text.replace(old, new))
        return True

    # Complex case: text may span multiple runs
    # Rebuild by replacing the first occurrence
    new_full = full_text.replace(old, new, 1)

    # Clear all runs and create a new one with the updated text
    # This is safe because we preserve the paragraph object
    for run in list(paragraph.runs):
        run_element = run._element
        parent = run_element.getparent()
        if parent is not None:
            parent.remove(run_element)

    # Get the paragraph's rPr (run properties) if available
    paragraph.add_run(new_full)
    return True


def _set_cell_value(cell: _Cell, value: str) -> None:
    """
    Set the value of a cell by replacing text in its first paragraph.
    Preserves cell structure, borders, and formatting.
    
    Does NOT use cell.text = value (which destroys XML).
    Does NOT delete and recreate paragraphs.
    """
    if not cell.paragraphs:
        return

    # Work with the first paragraph in the cell
    first_para = cell.paragraphs[0]

    # Get existing text
    existing_text = first_para.text

    # Clear existing runs while preserving the paragraph
    _clear_paragraph_runs(first_para)

    # Add the new value as a single run
    first_para.add_run(value)


def _find_table_by_keywords(doc: _Document, keywords: list[str]) -> Table:
    """
    Locate a table in the document by searching for keywords in all cells.
    """
    wanted = [_clean(k) for k in keywords]
    for table in doc.tables:
        blob = _clean(" ".join(_cell_text(c) for r in table.rows for c in r.cells))
        if all(k in blob for k in wanted):
            return table
    raise ValueError(f"Table with keywords not found: {keywords}")


def _find_row_index_contains(table: Table, needle: str) -> int:
    """
    Find the index of a table row that contains the needle text.
    """
    n = _clean(needle)
    for idx, row in enumerate(table.rows):
        row_blob = _clean(" ".join(_cell_text(c) for c in row.cells))
        if n in row_blob:
            return idx
    return -1


def _replace_text_in_cell(cell: _Cell, old: str, new: str) -> bool:
    """
    Replace text in all paragraphs of a cell safely using run-level operations.
    """
    replaced_any = False
    for paragraph in cell.paragraphs:
        if _replace_text_in_paragraph(paragraph, old, new):
            replaced_any = True
    return replaced_any


def _force_phrase_black_in_cell(cell: _Cell, phrase: str) -> int:
    """
    Force font color to black for runs containing the given phrase in a cell.
    Returns count of runs updated.
    """
    updated = 0
    needle = _clean(phrase)
    for paragraph in cell.paragraphs:
        for run in paragraph.runs:
            if needle in _clean(run.text or ""):
                run.font.color.rgb = RGBColor(0, 0, 0)
                updated += 1
    return updated


def force_phrase_black_everywhere(doc: _Document, phrase: str) -> int:
    """
    Force all runs to black in any paragraph that contains the phrase.
    Scans body paragraphs, table cells, and headers/footers.
    """
    target = _clean(phrase)
    updated = 0
    black = RGBColor(0, 0, 0)

    def _force_para_black_if_contains(paragraph: Paragraph) -> int:
        if target not in _clean(paragraph.text or ""):
            return 0
        count = 0
        for run in paragraph.runs:
            run.font.color.rgb = black
            count += 1
        return count

    for paragraph in doc.paragraphs:
        updated += _force_para_black_if_contains(paragraph)

    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    updated += _force_para_black_if_contains(paragraph)

    for section in doc.sections:
        for header_or_footer in [section.header, section.first_page_header, section.even_page_header,
                                 section.footer, section.first_page_footer, section.even_page_footer]:
            if header_or_footer is None:
                continue

            for paragraph in header_or_footer.paragraphs:
                updated += _force_para_black_if_contains(paragraph)

            for table in header_or_footer.tables:
                for row in table.rows:
                    for cell in row.cells:
                        for paragraph in cell.paragraphs:
                            updated += _force_para_black_if_contains(paragraph)

    return updated


def force_green_runs_black_everywhere(doc: _Document) -> int:
    """
    Force all green-colored runs to black across body, tables, and headers/footers.
    """
    updated = 0
    green = RGBColor(0, 176, 80)
    black = RGBColor(0, 0, 0)

    def _fix_run_color(run) -> int:
        color = run.font.color.rgb
        if color is not None and color == green:
            run.font.color.rgb = black
            return 1
        return 0

    for paragraph in doc.paragraphs:
        for run in paragraph.runs:
            updated += _fix_run_color(run)

    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    for run in paragraph.runs:
                        updated += _fix_run_color(run)

    for section in doc.sections:
        for header_or_footer in [section.header, section.first_page_header, section.even_page_header,
                                 section.footer, section.first_page_footer, section.even_page_footer]:
            if header_or_footer is None:
                continue

            for paragraph in header_or_footer.paragraphs:
                for run in paragraph.runs:
                    updated += _fix_run_color(run)

            for table in header_or_footer.tables:
                for row in table.rows:
                    for cell in row.cells:
                        for paragraph in cell.paragraphs:
                            for run in paragraph.runs:
                                updated += _fix_run_color(run)

    return updated


def force_qacoe_runs_black_everywhere(doc: _Document) -> int:
    """
    Force QA/CoE paragraph runs to pure black across body, tables, and headers/footers.
    Uses paragraph-level matching so split runs like "Q" + "A " + "CoE" are handled.
    """
    updated = 0
    black = RGBColor(0, 0, 0)

    def _fix_paragraph_if_qacoe(paragraph: Paragraph) -> int:
        ptxt = (paragraph.text or "").lower()
        if "qa" not in ptxt and "coe" not in ptxt:
            return 0

        count = 0
        for run in paragraph.runs:
            if run.font.color.rgb != black:
                run.font.color.rgb = black
                count += 1
        return count

    for paragraph in doc.paragraphs:
        updated += _fix_paragraph_if_qacoe(paragraph)

    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    updated += _fix_paragraph_if_qacoe(paragraph)

    for section in doc.sections:
        for header_or_footer in [section.header, section.first_page_header, section.even_page_header,
                                 section.footer, section.first_page_footer, section.even_page_footer]:
            if header_or_footer is None:
                continue

            for paragraph in header_or_footer.paragraphs:
                updated += _fix_paragraph_if_qacoe(paragraph)

            for table in header_or_footer.tables:
                for row in table.rows:
                    for cell in row.cells:
                        for paragraph in cell.paragraphs:
                            updated += _fix_paragraph_if_qacoe(paragraph)

    return updated


def force_qacoe_black_in_xml(doc: _Document) -> int:
    """
    Force QA/CoE text color to black at XML level, including shape/textbox text.
    Uses paragraph-level matching so split runs like "Q" + "A " + "CoE" are handled.
    """
    w_ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    a_ns = "http://schemas.openxmlformats.org/drawingml/2006/main"
    updated = 0

    roots = [doc._element]
    for section in doc.sections:
        for header_or_footer in [
            section.header,
            section.first_page_header,
            section.even_page_header,
            section.footer,
            section.first_page_footer,
            section.even_page_footer,
        ]:
            if header_or_footer is not None:
                roots.append(header_or_footer._element)

    def _contains_qacoe(text: str) -> bool:
        t = (text or "").lower()
        return "qa" in t or "coe" in t

    def _child_by_localname(parent, name: str):
        for child in parent:
            if etree.QName(child).localname == name:
                return child
        return None

    def _ensure_w_run_black(run) -> int:
        rpr = _child_by_localname(run, "rPr")
        if rpr is None:
            rpr = etree.Element("{%s}rPr" % w_ns)
            run.insert(0, rpr)

        color = _child_by_localname(rpr, "color")
        if color is None:
            color = etree.Element("{%s}color" % w_ns)
            rpr.append(color)

        w_val_attr = "{%s}val" % w_ns
        if color.get(w_val_attr) != "000000":
            color.set(w_val_attr, "000000")
            return 1
        return 0

    def _ensure_a_run_black(arun) -> int:
        arpr = _child_by_localname(arun, "rPr")
        if arpr is None:
            arpr = etree.Element("{%s}rPr" % a_ns)
            arun.insert(0, arpr)

        solid = _child_by_localname(arpr, "solidFill")
        if solid is None:
            solid = etree.Element("{%s}solidFill" % a_ns)
            arpr.append(solid)

        srgb = _child_by_localname(solid, "srgbClr")
        if srgb is None:
            srgb = etree.Element("{%s}srgbClr" % a_ns)
            solid.append(srgb)

        if srgb.get("val") != "000000":
            srgb.set("val", "000000")
            return 1
        return 0

    # WordprocessingML paragraphs (w:p)
    for root in roots:
        for para in root.xpath(".//*[local-name()='p']"):
            if etree.QName(para).namespace != w_ns:
                continue
            texts = [n for n in para.xpath(".//*[local-name()='t']") if etree.QName(n).namespace == w_ns]
            para_text = "".join((t.text or "") for t in texts)
            if not _contains_qacoe(para_text):
                continue
            for run in [n for n in para.xpath("./*[local-name()='r']") if etree.QName(n).namespace == w_ns]:
                updated += _ensure_w_run_black(run)

    # DrawingML paragraphs (a:p) for text boxes/shapes
    for root in roots:
        for para in root.xpath(".//*[local-name()='p']"):
            if etree.QName(para).namespace != a_ns:
                continue
            texts = [n for n in para.xpath(".//*[local-name()='t']") if etree.QName(n).namespace == a_ns]
            para_text = "".join((t.text or "") for t in texts)
            if not _contains_qacoe(para_text):
                continue
            for arun in [n for n in para.xpath("./*[local-name()='r']") if etree.QName(n).namespace == a_ns]:
                updated += _ensure_a_run_black(arun)

    return updated


def _clear_cell_content(cell: _Cell) -> None:
    """
    Clear all text content from a cell while preserving cell structure.
    Does NOT delete paragraphs.
    """
    for paragraph in cell.paragraphs:
        _clear_paragraph_runs(paragraph)


def _unique_cells_in_row(row) -> list[_Cell]:
    """
    Return unique physical cells for a row (deduplicates merged-cell aliases).
    """
    seen = set()
    unique = []
    for cell in row.cells:
        key = id(cell._tc)
        if key in seen:
            continue
        seen.add(key)
        unique.append(cell)
    return unique


def _insert_paragraph_before_table(table: Table, text: str) -> Paragraph:
    """
    Insert a paragraph immediately before a table in the document body.
    """
    p = OxmlElement("w:p")
    table._tbl.addprevious(p)
    paragraph = Paragraph(p, table._parent)
    paragraph.add_run(text)
    return paragraph


def _find_cell_index_contains(cells: list[_Cell], needle: str) -> int:
    """
    Find index of first cell whose text contains needle. Returns -1 if not found.
    """
    n = _clean(needle)
    for idx, cell in enumerate(cells):
        if n in _clean(_cell_text(cell)):
            return idx
    return -1


def _set_first_value_cell_after_label(row, label: str, value: str, protected_labels: list[str] | None = None) -> bool:
    """
    In a row, find label cell and set the first non-label cell to value.
    """
    cells = _unique_cells_in_row(row)
    label_idx = _find_cell_index_contains(cells, label)
    if label_idx < 0:
        return False

    tokens = [_clean(label)]
    if protected_labels:
        tokens.extend(_clean(x) for x in protected_labels)

    for i in range(label_idx + 1, len(cells)):
        txt = _clean(_cell_text(cells[i]))
        if any(tok in txt for tok in tokens):
            continue
        _set_cell_value(cells[i], value)
        return True
    return False


def _set_all_value_cells_after_label(row, label: str, value: str, protected_labels: list[str] | None = None) -> bool:
    """
    In a row, find label cell and set all non-label cells after it to value.
    """
    cells = _unique_cells_in_row(row)
    label_idx = _find_cell_index_contains(cells, label)
    if label_idx < 0:
        return False

    tokens = [_clean(label)]
    if protected_labels:
        tokens.extend(_clean(x) for x in protected_labels)

    updated = False
    for i in range(label_idx + 1, len(cells)):
        txt = _clean(_cell_text(cells[i]))
        if any(tok in txt for tok in tokens):
            continue
        _set_cell_value(cells[i], value)
        updated = True
    return updated


def _is_instruction_text(text: str) -> bool:
    """
    Check if a paragraph is an instruction line that should be removed.
    Uses both regex patterns and exact text matching.
    """
    normalized = _clean(text)
    if not normalized:
        return False

    for pattern in INSTRUCTION_PATTERNS:
        if re.search(pattern, normalized, flags=re.IGNORECASE):
            return True

    for marker in GREEN_INSTRUCTION_TEXTS:
        if _clean(marker).rstrip(".") in normalized.rstrip("."):
            return True

    return False


def _delete_paragraph_safely(paragraph: Paragraph) -> bool:
    """
    Delete a paragraph from the document tree if it's safe to do so.
    
    Returns True if deleted, False if skipped.
    
    WARNING: Only delete paragraphs that are:
    - Direct document paragraphs (not in tables)
    - Not part of headers/footers critical structure
    
    Never delete paragraphs from inside table cells.
    """
    element = paragraph._element
    parent = element.getparent()
    
    # Safety check: don't delete if parent is a table cell (tc element)
    if parent is not None and parent.tag.endswith('}tc'):
        return False
    
    # Safety check: don't delete if parent is header/footer without careful consideration
    if parent is not None and (parent.tag.endswith('}hdr') or parent.tag.endswith('}ftr')):
        # Could be risky; log it
        logging.debug("Skipping paragraph deletion from header/footer: %s", element.tag)
        return False
    
    # Safe to delete
    if parent is not None:
        try:
            parent.remove(element)
            return True
        except Exception as e:
            logging.warning("Failed to delete paragraph: %s", e)
            return False
    
    return False


def update_cover_page(doc: _Document) -> None:
    """
    Update the cover page by replacing placeholder text with {header_title}.
    """
    try:
        table = _find_table_by_keywords(doc, ["<Project ID Project Name>"])
        qacoe_color_fixes = 0
        for row in table.rows:
            for cell in row.cells:
                _replace_text_in_cell(cell, "<Project ID Project Name>", "{header_title}")
                qacoe_color_fixes += _force_phrase_black_in_cell(cell, "QA CoE")
        logging.info("Cover page updated (QA CoE black fixes: %d)", qacoe_color_fixes)
    except ValueError as e:
        logging.warning("Cover page table not found: %s", e)


def update_purpose_scope(doc: _Document) -> None:
    """
    Update the purpose/scope section with docxtemplater placeholder.
    """
    old = "<mention purpose of this document, including scope of work accomplished>"
    new = "This document serves as the SIT/UAT sign-off for the testing of {project_title}"
    
    count = 0
    for paragraph in doc.paragraphs:
        if _replace_text_in_paragraph(paragraph, old, new):
            count += 1
    
    if count > 0:
        logging.info("Purpose/scope updated (%d occurrences)", count)
    else:
        logging.warning("Purpose/scope text not found")


def update_change_control(doc: _Document) -> None:
    """
    Update the version/change control table with placeholders.
    Uses safe cell value setting (no cell.text assignment).
    """
    try:
        table = _find_table_by_keywords(doc, ["Version", "Author(s)", "Change Description"])
        if len(table.rows) > 1:
            row = table.rows[1]
            if len(row.cells) >= 5:
                _set_cell_value(row.cells[0], "{version}")
                _set_cell_value(row.cells[1], "{date}")
                _set_cell_value(row.cells[2], "{author}")
                _set_cell_value(row.cells[3], "")
                _set_cell_value(row.cells[4], "Initial Draft")
        logging.info("Change control updated")
    except (ValueError, IndexError) as e:
        logging.warning("Change control update failed: %s", e)


def update_reference_documents(doc: _Document) -> None:
    """
    Update the reference documents table.
    Preserves table structure, only updates value cells.
    """
    try:
        table = _find_table_by_keywords(doc, ["Document #", "Title / Hyperlink", "Document Owner"])
        if len(table.rows) > 1:
            row = table.rows[1]
            if len(row.cells) >= 3:
                _set_cell_value(row.cells[0], "1")
                _set_cell_value(row.cells[1], "{story_name}")
                _set_cell_value(row.cells[2], "{story_owner}")

        # Remove sample row like "2 Test Artifacts" without touching headers.
        for ridx in range(2, len(table.rows)):
            row = table.rows[ridx]
            row_blob = _clean(" ".join(_cell_text(c) for c in row.cells))
            first_cell = _clean(_cell_text(row.cells[0])) if row.cells else ""
            if "test artifacts" in row_blob or first_cell == "2":
                for cell in row.cells:
                    _clear_cell_content(cell)
        logging.info("Reference documents updated")
    except (ValueError, IndexError) as e:
        logging.warning("Reference documents update failed: %s", e)


def update_project_information(doc: _Document) -> None:
    """
    Update the project information table (Title, PRJ ID, Release, Sprint).
    Dynamically locates each label and populates ONLY the immediately next value cell.
    Preserves all labels and structure.
    """
    try:
        table = _find_table_by_keywords(doc, ["Project Title:", "Project PRJ ID:", "Cycle/Sprint Name"])

        label_tokens = [
            "project title",
            "project prj id",
            "project name/release name",
            "release",
            "cycle/sprint name",
            "sprint name",
        ]

        def _unique_cells(row_obj):
            seen = set()
            unique = []
            for cell in row_obj.cells:
                key = id(cell._tc)
                if key in seen:
                    continue
                seen.add(key)
                unique.append(cell)
            return unique

        def _is_label_text(text: str) -> bool:
            txt = _clean(text)
            return any(token in txt for token in label_tokens)

        def _find_label_position(tbl: Table, label: str) -> tuple[int, int] | None:
            lbl = _clean(label)
            for r_idx, row in enumerate(tbl.rows):
                cells = _unique_cells(row)
                for c_idx, cell in enumerate(cells):
                    if lbl in _clean(_cell_text(cell)):
                        return (r_idx, c_idx)
            return None

        def _set_next_value_cell(tbl: Table, label: str, value: str) -> bool:
            pos = _find_label_position(tbl, label)
            if pos is None:
                return False

            r_idx, c_idx = pos
            cells = _unique_cells(tbl.rows[r_idx])
            for i in range(c_idx + 1, len(cells)):
                candidate_text = _cell_text(cells[i])
                if _is_label_text(candidate_text):
                    continue
                _set_cell_value(cells[i], value)
                return True
            return False

        _set_next_value_cell(table, "Project Title", "{project_title}")
        _set_next_value_cell(table, "Project PRJ ID", "{project_prj_id}")

        if not _set_next_value_cell(table, "Project Name/Release Name", "{release_name}"):
            _set_next_value_cell(table, "Release", "{release_name}")

        if not _set_next_value_cell(table, "Cycle/Sprint Name", "{sprint_name}"):
            _set_next_value_cell(table, "Sprint Name", "{sprint_name}")

        logging.info("Project information updated")
    except (ValueError, IndexError) as e:
        logging.warning("Project information update failed: %s", e)


def update_project_description(doc: _Document) -> None:
    """
    Update the project description section.
    """
    try:
        table = _find_table_by_keywords(doc, ["Project Description:"])
        row_idx = _find_row_index_contains(table, "Project Description:")
        if row_idx >= 0 and len(table.rows) > row_idx:
            row = table.rows[row_idx]
            _set_first_value_cell_after_label(
                row,
                "Project Description",
                "{project_description}",
                protected_labels=["Applications/Devices Under Test", "Project Name/Release Name", "Cycle/Sprint Name"],
            )
        logging.info("Project description updated")
    except (ValueError, IndexError) as e:
        logging.warning("Project description update failed: %s", e)


def update_applications(doc: _Document) -> None:
    """
    Update the applications/devices under test section.
    """
    try:
        table = _find_table_by_keywords(doc, ["Applications/Devices Under Test:"])
        row_idx = _find_row_index_contains(table, "Applications/Devices Under Test:")
        if row_idx >= 0 and len(table.rows) > row_idx:
            row = table.rows[row_idx]
            _set_first_value_cell_after_label(
                row,
                "Applications/Devices Under Test",
                "• {applications}",
                protected_labels=["Project Description", "In Scope Items Tested", "Out of Scope Items NOT Tested"],
            )
        logging.info("Applications updated")
    except (ValueError, IndexError) as e:
        logging.warning("Applications update failed: %s", e)


def update_deliverables(doc: _Document) -> None:
    """
    Update the deliverables section.
    Removes instruction marker and populates only value cells (skipping label row).
    """
    try:
        table = _find_table_by_keywords(doc, ["List of Deliverables Completed:"])
        marker = "<List the deliverable completed to test this project>"

        # Capture target location BEFORE marker removal.
        label_idx = _find_row_index_contains(table, "List of Deliverables Completed")
        marker_idx = _find_row_index_contains(table, marker)

        # Remove instruction text wherever it appears in this table.
        for row in table.rows:
            for cell in row.cells:
                _replace_text_in_cell(cell, marker, "")

        # Choose the specific row that holds the deliverables value area.
        target_idx = -1
        if marker_idx >= 0:
            target_idx = marker_idx
        elif label_idx >= 0 and label_idx + 1 < len(table.rows):
            target_idx = label_idx + 1
        elif label_idx >= 0:
            target_idx = label_idx

        if target_idx >= 0 and target_idx < len(table.rows):
            row = table.rows[target_idx]
            cells = _unique_cells_in_row(row)

            # If label and value are in same row, skip label cells.
            # Otherwise (value-only row), populate non-label/empty cells.
            label_tokens = [
                "list of deliverables completed",
                "project title",
                "project prj id",
                "project name/release name",
                "cycle/sprint name",
                "project description",
                "applications/devices under test",
            ]

            updated_any = False
            for cell in cells:
                txt = _clean(_cell_text(cell))
                if any(tok in txt for tok in label_tokens):
                    continue
                _set_cell_value(cell, "{deliverables}")
                updated_any = True

            # Fallback for merged/single value cell cases: write first non-label cell.
            if not updated_any:
                for cell in cells:
                    txt = _clean(_cell_text(cell))
                    if any(tok in txt for tok in label_tokens):
                        continue
                    _set_cell_value(cell, "{deliverables}")
                    break

        logging.info("Deliverables updated")
    except (ValueError, IndexError) as e:
        logging.warning("Deliverables update failed: %s", e)


def update_scope_items(doc: _Document) -> None:
    """
    Update the in-scope and out-of-scope items sections.
    """
    try:
        table = _find_table_by_keywords(doc, ["In Scope Items Tested?", "Out of Scope Items NOT Tested?"])
        in_idx = _find_row_index_contains(table, "In Scope Items Tested?")
        out_idx = _find_row_index_contains(table, "Out of Scope Items NOT Tested?")

        if in_idx >= 0 and len(table.rows) > in_idx:
            row = table.rows[in_idx]
            _set_all_value_cells_after_label(
                row,
                "In Scope Items Tested",
                "{in_scope}",
                protected_labels=["Out of Scope Items NOT Tested", "Applications/Devices Under Test"],
            )

        if out_idx >= 0 and len(table.rows) > out_idx:
            row = table.rows[out_idx]
            _set_all_value_cells_after_label(
                row,
                "Out of Scope Items NOT Tested",
                "{out_of_scope}",
                protected_labels=["In Scope Items Tested", "Outstanding Issues", "Additional Comments"],
            )
        
        logging.info("Scope items updated")
    except (ValueError, IndexError) as e:
        logging.warning("Scope items update failed: %s", e)


def update_signoff_response(doc: _Document) -> None:
    """
    Update the sign-off response section including outstanding issues and additional comments.
    """
    try:
        table = _find_table_by_keywords(doc, ["Sign-off /Acceptance Response"])
        row_idx = _find_row_index_contains(table, "Sign-off /Acceptance Response")
        
        # Clean the checkbox instruction marker from the first few cells
        marker = "<Check the box accordingly when giving signoff>"
        if row_idx >= 0 and len(table.rows) > row_idx:
            row = table.rows[row_idx]
            for cell in _unique_cells_in_row(row):
                _replace_text_in_cell(cell, marker, "")

        # Outstanding Issues
        out_idx = _find_row_index_contains(table, "Outstanding Issues")
        if out_idx >= 0 and len(table.rows) > out_idx:
            row = table.rows[out_idx]
            _set_all_value_cells_after_label(
                row,
                "Outstanding Issues",
                "{outstanding_issues}",
                protected_labels=["Additional Comments", "Sign-off /Acceptance Response"],
            )

        # Additional Comments
        add_idx = _find_row_index_contains(table, "Additional Comments")
        if add_idx >= 0 and len(table.rows) > add_idx:
            row = table.rows[add_idx]
            _set_all_value_cells_after_label(
                row,
                "Additional Comments",
                "{additional_comments}",
                protected_labels=["Outstanding Issues", "Sign-off /Acceptance Response"],
            )
        
        logging.info("Signoff response/outstanding/additional comments updated")
    except (ValueError, IndexError) as e:
        logging.warning("Signoff response update failed: %s", e)


def update_exit_criteria(doc: _Document) -> None:
    """
    Update the exit criteria section by replacing exactly 3 data rows.
    Keeps section heading and header rows unchanged.
    """
    try:
        table = _find_table_by_keywords(doc, ["Exit Criteria Evaluation"])
        marker = "<list the exit criteria evaluation by component, status and remark>"

        # Remove instruction marker text if present.
        for row in table.rows:
            for cell in _unique_cells_in_row(row):
                _replace_text_in_cell(cell, marker, "")

        # Find section heading and then header row after it.
        eval_idx = _find_row_index_contains(table, "Exit Criteria Evaluation")
        search_start = eval_idx + 1 if eval_idx >= 0 else 0

        header_idx = -1
        header_component_idx = 0
        header_status_idx = -1
        header_remarks_idx = -1

        for idx in range(search_start, len(table.rows)):
            cells = _unique_cells_in_row(table.rows[idx])
            status_idx = -1
            remarks_idx = -1
            component_idx = -1

            for c_idx, cell in enumerate(cells):
                txt = _clean(_cell_text(cell))
                if status_idx < 0 and "status" in txt:
                    status_idx = c_idx
                if remarks_idx < 0 and "remark" in txt:
                    remarks_idx = c_idx
                if component_idx < 0 and "component" in txt:
                    component_idx = c_idx

            if status_idx >= 0 and remarks_idx >= 0:
                header_idx = idx
                header_status_idx = status_idx
                header_remarks_idx = remarks_idx
                header_component_idx = component_idx if component_idx >= 0 else 0
                break

        if header_idx < 0:
            logging.warning("Exit criteria header row not found")
            return

        # Restore heading text if it was overwritten earlier.
        if eval_idx < 0 and header_idx > 0:
            eval_idx = header_idx - 1
        if eval_idx >= 0 and eval_idx < len(table.rows):
            heading_cells = _unique_cells_in_row(table.rows[eval_idx])
            if heading_cells:
                _set_cell_value(heading_cells[0], "Exit Criteria Evaluation:")

        criteria_rows = [
            {
                "component": "No Priority-1 or Priority-2 defects outstanding from system integration testing",
                "status": "All Priority-1 and Priority-2 defects are resolved and closed",
                "remark": "Yes",
            },
            {
                "component": "All medium and low issues accepted and signed-off",
                "status": "All medium and Low issues are resolved and closed.\nApart from 3 defects which are blocked and need to be confirmed by the business but do not impact the current validation",
                "remark": "Yes",
            },
            {
                "component": "Test Phase Summary completed and signed off",
                "status": "Test Phase Summary completed",
                "remark": "Yes",
            },
        ]

        # Overwrite exactly 3 rows immediately after the header.
        for i, data in enumerate(criteria_rows):
            row_idx = header_idx + 1 + i
            if row_idx >= len(table.rows):
                logging.warning("Exit criteria data row %d missing; skipped", i + 1)
                continue

            cells = _unique_cells_in_row(table.rows[row_idx])
            if header_component_idx < len(cells):
                _set_cell_value(cells[header_component_idx], data["component"])
            if header_status_idx < len(cells):
                _set_cell_value(cells[header_status_idx], data["status"])
            if header_remarks_idx < len(cells):
                _set_cell_value(cells[header_remarks_idx], data["remark"])

        logging.info("Exit criteria section updated with 3 rows")
    except (ValueError, IndexError) as e:
        logging.warning("Exit criteria update failed: %s", e)


def update_final_defect_status(doc: _Document) -> None:
    """
    Update the final defect status table with severity counts.
    Dynamically locates rows by their first cell content (Open/Closed/Grand Total).
    Populates remaining cells with severity placeholders.
    """
    try:
        table = _find_table_by_keywords(doc, ["Final Defect Status:", "Severity / Priority"])
        
        # Clear instruction row if present
        inst_idx = _find_row_index_contains(table, "<List the final defect status counts for your project>")
        if inst_idx >= 0 and len(table.rows) > inst_idx:
            row = table.rows[inst_idx]
            for cell in row.cells:
                _clear_cell_content(cell)

        def _unique_cells(row_obj):
            """Deduplicate cells by their underlying XML element ID."""
            seen = set()
            unique = []
            for cell in row_obj.cells:
                key = id(cell._tc)
                if key in seen:
                    continue
                seen.add(key)
                unique.append(cell)
            return unique

        def _find_row_by_first_cell(tbl: Table, label: str) -> int | None:
            """Find row index where first cell contains the label text."""
            lbl_clean = _clean(label)
            for r_idx, row in enumerate(tbl.rows):
                if row.cells:
                    first_cell_text = _clean(_cell_text(row.cells[0]))
                    if lbl_clean in first_cell_text:
                        return r_idx
            return None

        def populate_severity_row(row, label_text: str, severity_values: list[str]) -> None:
            """Populate severity row: keep label in first cell, add severity values in remaining cells."""
            cells = _unique_cells(row)
            if len(cells) < 1:
                return
            
            # Keep label in first cell
            _set_cell_value(cells[0], label_text)
            
            # Populate severity columns (critical, major, medium, minor, trivial, total)
            for i, value in enumerate(severity_values, start=1):
                if i < len(cells):
                    _set_cell_value(cells[i], value)

        # Update Open row
        open_idx = _find_row_by_first_cell(table, "Open")
        if open_idx is not None:
            populate_severity_row(
                table.rows[open_idx],
                "Open",
                ["{critical_blocked}", "{major_blocked}", "{medium_blocked}", 
                 "{minor_blocked}", "{trivial_blocked}", "{total_blocked}"]
            )

        # Update Closed row
        closed_idx = _find_row_by_first_cell(table, "Closed")
        if closed_idx is not None:
            populate_severity_row(
                table.rows[closed_idx],
                "Closed",
                ["{critical_closed}", "{major_closed}", "{medium_closed}", 
                 "{minor_closed}", "{trivial_closed}", "{total_closed}"]
            )

        # Update Grand Total row
        total_idx = _find_row_by_first_cell(table, "Grand Total")
        if total_idx is not None:
            populate_severity_row(
                table.rows[total_idx],
                "Grand Total",
                ["{critical_total}", "{major_total}", "{medium_total}", 
                 "{minor_total}", "{trivial_total}", "{grand_total}"]
            )

        logging.info("Final defect status updated")
    except (ValueError, IndexError) as e:
        logging.warning("Final defect status update failed: %s", e)


def update_execution_report(doc: _Document) -> None:
    """
    Update the execution/defect summary report sections.
    Appends placeholders inline with labels using tab spacing.
    """
    try:
        table = _find_table_by_keywords(doc, ["Final Execution Report", "Prepared By:"])

        # Remove all instruction markers for execution and defect summary
        markers_to_remove = [
            "<Attach the final execution report as reference>",
            "<Attach the Final execution report as reference>",
            "<Attach the final defect summary report sheet if present as reference>",
        ]
        for row in table.rows:
            for cell in row.cells:
                for marker in markers_to_remove:
                    _replace_text_in_cell(cell, marker, "")

        def _set_inline_label_value(tbl: Table, label_text: str, canonical_label: str, value: str) -> int:
            """Find label cell and set canonical inline value, returning updated row index or -1."""
            lbl = _clean(label_text)
            for r_idx, row in enumerate(tbl.rows):
                cells = _unique_cells_in_row(row)
                for cell in cells:
                    if lbl in _clean(_cell_text(cell)):
                        # Clear all existing paragraphs/runs to avoid duplicate leftover lines.
                        _clear_cell_content(cell)
                        if cell.paragraphs:
                            cell.paragraphs[0].add_run(f"{canonical_label} \t {value}")
                        return r_idx
            return -1

        def _clear_duplicate_label_rows(tbl: Table, label_text: str, keep_row_idx: int) -> None:
            """Clear duplicate rows containing the same label, preserving the canonical row."""
            lbl = _clean(label_text)
            for r_idx, row in enumerate(tbl.rows):
                if r_idx == keep_row_idx:
                    continue
                row_blob = _clean(" ".join(_cell_text(c) for c in row.cells))
                if lbl in row_blob:
                    for cell in _unique_cells_in_row(row):
                        _clear_cell_content(cell)

        final_exec_row_idx = _set_inline_label_value(table, "Final Execution Report", "Final Execution Report:", "{test_evidences}")
        if final_exec_row_idx >= 0:
            _clear_duplicate_label_rows(table, "Final Execution Report", final_exec_row_idx)
        _set_inline_label_value(table, "Defect Summary Report/Issues sheet", "Defect Summary Report/Issues sheet:", "{defect_summary}")

        logging.info("Execution report and defect summary updated")
    except (ValueError, IndexError) as e:
        logging.warning("Execution report update failed: %s", e)


def update_prepared_by(doc: _Document) -> None:
    """
    Update the prepared by section with name and date placeholders.
    """
    try:
        table = _find_table_by_keywords(doc, ["Prepared By:"])
        
        # Remove instruction markers for prepared by section
        markers_to_remove = [
            "<list the name/names who prepared this document>",
            "<List the name/names who prepared this document>",
        ]
        for row in table.rows:
            for cell in row.cells:
                for marker in markers_to_remove:
                    _replace_text_in_cell(cell, marker, "")
        
        idx = _find_row_index_contains(table, "Prepared By")

        if idx >= 0 and (idx + 1) < len(table.rows):
            value_row = table.rows[idx + 1]
            cells = _unique_cells_in_row(value_row)

            if len(cells) >= 2:
                _set_cell_value(cells[0], "{prepared_by}")
                _set_cell_value(cells[1], "{prepared_date}")
            elif len(cells) == 1:
                _set_cell_value(cells[0], "{prepared_by}\t{prepared_date}")
        
        logging.info("Prepared by section updated")
    except (ValueError, IndexError) as e:
        logging.warning("Prepared by update failed: %s", e)


def update_signoff_approvals(doc: _Document) -> None:
    """
    Update the sign-off approvals table with roles and names.
    Preserves table structure, updates only value cells.
    """
    try:
        table = _find_table_by_keywords(doc, ["Position", "Approval Date"])

        # Remove instruction marker text while preserving the heading row.
        approval_marker = "<List stakeholders required for approval>"
        for row in table.rows:
            for cell in row.cells:
                _replace_text_in_cell(cell, approval_marker, "")
        
        # Define the rows we want to populate
        rows_data = [
            ("QA Domain Manager", "Avineet Gupta", ""),
            ("QA Portfolio Manager", "Tim O'Brien", ""),
            ("Product Owner", "{product_owner}", ""),
            ("Scrum Master", "{scrum_master}", ""),
        ]

        # Keep "Sign Off Approvals" heading and column header rows untouched.
        header_idx = -1
        for idx, row in enumerate(table.rows):
            row_blob = _clean(" ".join(_cell_text(c) for c in row.cells))
            if "position" in row_blob and "approval date" in row_blob:
                header_idx = idx
                break

        # Prefer existing in-table heading row from the source template.
        heading_row_idx = -1
        search_limit = header_idx if header_idx > 0 else len(table.rows)
        for idx in range(search_limit):
            row_blob = _clean(" ".join(_cell_text(c) for c in table.rows[idx].cells))
            if "sign off approvals" in row_blob or "stakeholders required for approval" in row_blob:
                heading_row_idx = idx
                break

        if heading_row_idx >= 0:
            heading_cells = _unique_cells_in_row(table.rows[heading_row_idx])
            if heading_cells:
                _set_cell_value(heading_cells[0], "Sign Off Approvals")
        else:
            # Fallback only when source table has no heading row.
            heading_para = _insert_paragraph_before_table(table, "Sign Off Approvals")
            if heading_para.runs:
                heading_para.runs[0].bold = True

        data_start = header_idx + 1 if header_idx >= 0 else 1

        # Ensure enough data rows (so Scrum Master is present at the end).
        while len(table.rows) < data_start + len(rows_data):
            table.add_row()

        for i, (position, name, approval_date) in enumerate(rows_data):
            row = table.rows[data_start + i]
            if len(row.cells) >= 3:
                _set_cell_value(row.cells[0], position)
                _set_cell_value(row.cells[1], name)
                _set_cell_value(row.cells[2], approval_date)

        logging.info("Signoff approvals updated")
    except (ValueError, IndexError) as e:
        logging.warning("Signoff approvals update failed: %s", e)


def remove_instruction_paragraphs(doc: _Document) -> None:
    """
    Remove instruction paragraphs from the document.
    
    Only deletes standalone paragraphs (NOT table cell paragraphs).
    Preserves all table structure and formatting.
    """
    removed = 0
    
    # Only process top-level document paragraphs and section headers/footers
    # Do NOT recurse into table cells
    
    # Document body paragraphs
    to_delete = []
    for paragraph in doc.paragraphs:
        if _is_instruction_text(paragraph.text or ""):
            to_delete.append(paragraph)
    
    for paragraph in to_delete:
        if _delete_paragraph_safely(paragraph):
            removed += 1
    
    # Header/footer paragraphs
    for section in doc.sections:
        for header_or_footer in [section.header, section.first_page_header, section.even_page_header,
                                 section.footer, section.first_page_footer, section.even_page_footer]:
            if header_or_footer is None:
                continue
            to_delete = []
            for paragraph in header_or_footer.paragraphs:
                if _is_instruction_text(paragraph.text or ""):
                    to_delete.append(paragraph)
            
            for paragraph in to_delete:
                if _delete_paragraph_safely(paragraph):
                    removed += 1
    
    logging.info("Instruction paragraphs removed: %d", removed)


def remove_empty_paragraphs(doc: _Document) -> None:
    """
    Remove empty paragraphs from the document (but not from table cells).
    
    Preservation rules:
    - Keep paragraphs with images, drawings, or objects (.pict, .drawing, .object)
    - Keep paragraphs with page breaks, section breaks
    - Keep initial row-starting paragraphs in tables
    - Only remove truly empty paragraphs from body and headers/footers
    """
    removed = 0
    
    # Document body paragraphs
    to_delete = []
    for paragraph in doc.paragraphs:
        text = (paragraph.text or "").strip()
        if text:
            continue
        
        # Check for embedded objects/images
        xml = paragraph._element.xml
        if any(marker in xml for marker in ["<w:drawing", "<w:pict", "<w:object", "<w:br", "w:type="]):
            continue
        
        to_delete.append(paragraph)
    
    for paragraph in to_delete:
        if _delete_paragraph_safely(paragraph):
            removed += 1
    
    # Header/footer paragraphs
    for section in doc.sections:
        for header_or_footer in [section.header, section.first_page_header, section.even_page_header,
                                 section.footer, section.first_page_footer, section.even_page_footer]:
            if header_or_footer is None:
                continue
            
            to_delete = []
            for paragraph in header_or_footer.paragraphs:
                text = (paragraph.text or "").strip()
                if text:
                    continue
                
                xml = paragraph._element.xml
                if any(marker in xml for marker in ["<w:drawing", "<w:pict", "<w:object", "<w:br", "w:type="]):
                    continue
                
                to_delete.append(paragraph)
            
            for paragraph in to_delete:
                if _delete_paragraph_safely(paragraph):
                    removed += 1
    
    logging.info("Empty paragraphs removed: %d", removed)


def normalize_fonts(doc: _Document) -> None:
    """
    Normalize font properties selectively for problematic text (instruction text, non-standard fonts).
    
    Updates only runs that are:
    - Not already Calibri 11pt
    - Part of removed instruction text
    
    Preserves intentional formatting and structure.
    """
    updated = 0
    target_font_name = "Calibri"
    target_font_size = Pt(11)
    target_color = RGBColor(0, 0, 0)

    def should_normalize_run(run) -> bool:
        """Check if a run should have its font normalized."""
        if run.font.name and run.font.name != target_font_name:
            return True
        if run.font.size and run.font.size != target_font_size:
            return True
        # Only normalize color if it's obviously wrong (like green instruction text)
        if run.font.color.rgb and run.font.color.rgb != target_color:
            # Only normalize if it's green (instruction color)
            try:
                if run.font.color.rgb == RGBColor(0, 176, 80):  # Green for instructions
                    return True
            except:
                pass
        return False

    # Document body
    for paragraph in doc.paragraphs:
        for run in paragraph.runs:
            if should_normalize_run(run):
                run.font.name = target_font_name
                run.font.size = target_font_size
                run.font.color.rgb = target_color
                updated += 1

    # Tables
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                for paragraph in cell.paragraphs:
                    for run in paragraph.runs:
                        if should_normalize_run(run):
                            run.font.name = target_font_name
                            run.font.size = target_font_size
                            run.font.color.rgb = target_color
                            updated += 1

    # Headers and footers
    for section in doc.sections:
        for header_or_footer in [section.header, section.first_page_header, section.even_page_header,
                                 section.footer, section.first_page_footer, section.even_page_footer]:
            if header_or_footer is None:
                continue
            
            for paragraph in header_or_footer.paragraphs:
                for run in paragraph.runs:
                    if should_normalize_run(run):
                        run.font.name = target_font_name
                        run.font.size = target_font_size
                        run.font.color.rgb = target_color
                        updated += 1
            
            # Tables in headers/footers
            for table in header_or_footer.tables:
                for row in table.rows:
                    for cell in row.cells:
                        for paragraph in cell.paragraphs:
                            for run in paragraph.runs:
                                if should_normalize_run(run):
                                    run.font.name = target_font_name
                                    run.font.size = target_font_size
                                    run.font.color.rgb = target_color
                                    updated += 1

    logging.info("Runs normalized (selective): %d", updated)


def _validate_input(path_obj: Path) -> None:
    """
    Validate that the input DOCX file exists and has a valid ZIP structure.
    DOCX files are actually ZIP archives.
    """
    if not path_obj.exists():
        raise FileNotFoundError(f"Input file not found: {path_obj}")
    
    with path_obj.open("rb") as stream:
        magic = stream.read(4)
        if magic != b"PK\x03\x04":
            raise ValueError(f"Invalid DOCX (not a ZIP): {path_obj}")
    
    logging.info("Input file validated: %s", path_obj)


def main() -> None:
    """
    Main orchestration function.
    
    Loads the input DOCX, applies all section-specific updates using safe
    run-level text operations, removes instruction text and empty paragraphs,
    normalizes fonts, and saves the output.
    """
    logging.basicConfig(
        level=logging.INFO, 
        format="%(asctime)s | %(levelname)s | %(message)s"
    )
    
    base_dir = Path(__file__).resolve().parent
    input_path = base_dir / INPUT_DOCX
    output_path = base_dir / OUTPUT_DOCX

    try:
        # Validate input
        _validate_input(input_path)
        logging.info("Loading document: %s", input_path)
        doc = Document(str(input_path))

        # Update all sections with safe cell/paragraph operations
        logging.info("Updating sections...")
        update_cover_page(doc)
        update_purpose_scope(doc)
        update_change_control(doc)
        update_reference_documents(doc)
        update_project_information(doc)
        update_project_description(doc)
        update_applications(doc)
        update_deliverables(doc)
        update_scope_items(doc)
        update_signoff_response(doc)
        update_exit_criteria(doc)
        update_final_defect_status(doc)
        update_execution_report(doc)
        update_prepared_by(doc)
        update_signoff_approvals(doc)

        # Cleanup: remove instruction text and empty paragraphs
        logging.info("Cleaning up...")
        remove_instruction_paragraphs(doc)
        remove_empty_paragraphs(doc)

        # Ensure green instruction-like text (including QA CoE on page 1) is black.
        green_to_black_updates = force_green_runs_black_everywhere(doc)
        logging.info("Green-to-black run color updates: %d", green_to_black_updates)
        qacoe_black_updates = force_qacoe_runs_black_everywhere(doc)
        logging.info("QA/CoE run color updates to black: %d", qacoe_black_updates)
        qacoe_xml_updates = force_qacoe_black_in_xml(doc)
        logging.info("QA/CoE XML color updates to black: %d", qacoe_xml_updates)
        
        # Normalize fonts (only modifies run properties, never recreates runs)
        logging.info("Normalizing fonts...")
        normalize_fonts(doc)

        # Save output
        logging.info("Saving document: %s", output_path)
        doc.save(str(output_path))
        logging.info("✓ Generated template written successfully: %s", output_path)

    except FileNotFoundError as e:
        logging.error("File not found: %s", e)
        raise
    except ValueError as e:
        logging.error("Invalid input: %s", e)
        raise
    except Exception as exc:
        logging.exception("Template conversion failed: %s", exc)
        raise


if __name__ == "__main__":
    main()
