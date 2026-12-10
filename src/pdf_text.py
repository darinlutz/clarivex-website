"""Prints the text of a PDF (argv[1] is JSON: {"path": ...}) as JSON on stdout, for the AI Management knowledge base
(src/lib/knowledge/extractText.ts). PyPDF2 only: no network, no model, nothing written."""

import json
import sys

from PyPDF2 import PdfReader

MAX_PAGES = 500


def main() -> None:
    reader = PdfReader(json.loads(sys.argv[1])["path"])
    if reader.is_encrypted:
        print(json.dumps({"error": "The PDF is encrypted"}))
        return
    pages = []
    for page in reader.pages[:MAX_PAGES]:
        pages.append(page.extract_text() or "")
    print(json.dumps({"text": "\n\n".join(pages), "pages": len(reader.pages)}))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001 - reported to the caller as JSON
        print(json.dumps({"error": f"Could not read the PDF: {type(error).__name__}"}))
