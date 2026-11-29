# Changelog

## 0.1.3 — 2026-11-29

- Published on Open VSX under the publisher name `wujastyk`; the extension's
  ID is now `wujastyk.tei-author-view`. If you installed the earlier
  `tei-scholar.tei-author-view`, uninstall it and install this one.

## 0.1.2 — 2026-11-29

- Icon: markup and page, split on the diagonal.

## 0.1.1 — 2026-11-29

- Published on Open VSX, so VSCodium installs and updates it from the
  Extensions view.
- README: screenshot; install instructions.

## 0.1.0 — 2026-11-28

First version, specified by Dominik Wujastyk and vibe-coded by Claude Opus 5.5.

- Author view for XML files: open beside the XML (`Ctrl+Alt+A`) or in its place
  (**Reopen Editor With…**).
- Rendering with CSS: built-in TEI stylesheet, plus your own files from the
  `teiAuthor.stylesheets` setting or `<?xml-stylesheet type="text/css"?>`.
- Click to see the element name (pop-up) and full path (bottom bar); cursor
  kept in step with the XML editor.
- Text editing written straight back into the XML; tags are protected.
  Typeable empty slots for `<l/>`, `<p/>` etc.
- Footnotes from TEI Scholar numbered, shown on hover, editable.
- **Tags** button to show all start and end tags.
