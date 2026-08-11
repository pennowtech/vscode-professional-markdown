# Professional Markdown Preview & PDF

![Professional Markdown Banner](media/banner.png)

A premium Visual Studio Code extension that allows you to preview your Markdown documents beautifully with professional print-style themes, render transparent diagram blocks (Mermaid and PlantUML), and export styled vector PDF documents locally.

## Features

- **Redesigned Dashboard**: A floating, collapsible glassmorphism control panel in the top-right corner to manage settings without taking up vertical viewport space.
- **Outlines Sidebar Drawer**: A slide-out panel on the left displaying the document outline. Clicking any heading scrolls the view smoothly.
- **Auto-generated Table of Contents**: Place `[TOC]` or `<!-- toc -->` inside your document, and the extension will compile a nested hyperlinked list of headings.
- **callout Alerts**: Renders GitHub-style warning panels (`> [!NOTE]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!TIP]`, `> [!CAUTION]`) with colored borders and headers.
- **5 Premium Themes**: 
  - **Modern**: Clean corporate layout with sleek indigo accents.
  - **Editorial**: Serif layout styled like a printed book.
  - **Minimal**: Plain monochrome design.
  - **Midnight**: High-contrast, dark mode presentation style.
  - **Vue.js**: Teal and dark slate colors inspired by official Vue.js branding.
- **4 Code Syntax Themes**: Switch highlighting styles independently between Github Light, VS 2015 Dark, Monokai, and Dracula.
- **Manual Page Breaks**: Horizontal rules (`---`) act as manual page break indicators, creating page breaks in the printed PDF.
- **Zero-Dependency PDF Export**: Uses the local Microsoft Edge (or Google Chrome) engine on your machine to print pixel-perfect vector PDFs, respecting your page sizes (A4, Letter, Legal) and margins (Compact, Normal, Generous).

## Extension Settings

This extension contributes the following configurations:

- `professionalMarkdown.theme`: Default theme to use (`modern`, `editorial`, `minimal`, `midnight`, `vue`).
- `professionalMarkdown.pageSize`: Default page size for exports (`A4`, `Letter`, `Legal`).
- `professionalMarkdown.margin`: Default margins (`compact`, `normal`, `generous`).

## Usage

1. Open a Markdown file (`.md`).
2. Right-click in the editor and select **Professional Markdown: Open Preview**.
3. Choose your theme, code theme, and paper settings in the floating control panel.
4. Click **Export PDF** to print. The generated PDF will open automatically.

## License

MIT
