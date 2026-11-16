from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
AUDIT = ROOT / "AFFINEX_AUDIT.md"
MATRIX = ROOT / "docs/research/AFFINEX_MATRIX.md"


def markdown_rows(section: str, numbered: bool = True):
    rows = []
    for line in section.splitlines():
        if not line.startswith("|") or line.startswith("|---"):
            continue
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if numbered and cells and cells[0].isdigit():
            rows.append(cells)
        elif not numbered and len(cells) > 2 and cells[2].strip("`").startswith("/"):
            rows.append(cells)
    return rows


audit_text = AUDIT.read_text(encoding="utf-8")
matrix_text = MATRIX.read_text(encoding="utf-8")
audit_ia = audit_text.split("## 1. Information architecture", 1)[1].split("## 2.", 1)[0]
matrix_body = matrix_text.split("## Ma trận 18 mục", 1)[1].split("## Nguồn công khai", 1)[0]

audit_rows = markdown_rows(audit_ia, numbered=False)
matrix_rows = markdown_rows(matrix_body)
audit_routes = [row[2].strip("`") for row in audit_rows]
matrix_routes = [row[3] for row in matrix_rows]

assert len(audit_routes) == 18, f"Audit route count expected 18, got {len(audit_routes)}"
assert len(matrix_routes) == 18, f"Matrix route count expected 18, got {len(matrix_routes)}"
assert matrix_routes == audit_routes, "Matrix routes/order do not match AFFINEX_AUDIT.md §1"
print("[PASS] AC1: 18 routes match AFFINEX_AUDIT.md §1 in order")

for row in matrix_rows:
    route = row[3]
    observed = row[4]
    unknown = row[6]
    source = row[7]
    assert "§" in source, f"Missing source for {route}"
    assert "high" in source or "medium" in source or "unknown" in source, f"Missing confidence/evidence label for {route}"
    assert "U" in unknown, f"Missing U classification for {route}"
    if route == "/overview":
        assert "nội dung Overview" in observed, "Overview content is not identified as observed"
    else:
        assert "Chỉ nhãn menu và route" in observed, f"Non-Overview route overstates O evidence: {route}"
        assert "đều U" in unknown or "vẫn U" in unknown, f"Unverified inner UI not explicitly kept U: {route}"
print("[PASS] AC2: every row includes source and confidence/evidence labels")
print("[PASS] AC3: only Overview content is O; other route bodies remain U")

assert "D — Designed" in matrix_text, "D classification is not defined"
assert "Không có hàng nào trong ma trận dùng D để mô tả Affinex" in matrix_text, "D proposals are not kept separate from Affinex evidence"
print("[PASS] AC4: D proposals are explicitly separated from Affinex evidence")

