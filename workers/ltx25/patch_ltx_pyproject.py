from pathlib import Path
import re

project = Path("/opt/LTX-2/packages/ltx-core/pyproject.toml")
text = project.read_text()

# This worker deliberately uses the supported Triton/eager DiffVAE fallback.
# Remove only the optional NATTEN extra and its dead wheel index, whose root
# currently returns 404. Keep the PyTorch CUDA indexes intact.
text = re.sub(
    r"(?ms)^\\[project\\.optional-dependencies\\]\\n.*?(?=^\\[|\\Z)",
    "",
    text,
)
text = re.sub(r'(?m)^natten = \\{ index = "natten" \\}\\n', "", text)
text, removed = re.subn(
    r'(?ms)^\\[\\[tool\\.uv\\.index\\]\\]\\nname = "natten"\\n.*?(?=^\\[|\\Z)',
    "",
    text,
)
if removed != 1:
    raise RuntimeError("Expected exactly one optional NATTEN index in pinned LTX source.")
project.write_text(text)
