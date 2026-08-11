# Professional Markdown Feature Test Document

This document is designed to test all of the premium features in your custom **Professional Markdown Preview & PDF** extension.

[TOC]

---

## 1. Callout Alerts Support

Here is how the new GitHub-style callouts look inside your documents:

> [!NOTE]
> This is a **Note** callout. Use it for general hints, background information, or design details.

> [!IMPORTANT]
> This is an **Important** callout. Use it to highlight critical facts or requirements that must be followed.

> [!WARNING]
> This is a **Warning** callout. Use it to alert users to potential bugs, data loss risk, or configuration caveats.

> [!TIP]
> This is a **Tip** callout. Use it to offer helpful shortcuts or efficiency advice.

> [!CAUTION]
> This is a **Caution** callout. Use it for high-risk actions.

---

## 2. Transparent Diagrams (PlantUML and Mermaid)

The diagrams below are rendered with a transparent background so they blend seamlessly into whichever page theme you choose (e.g. Midnight dark mode, or the light Editorial theme).

### PlantUML Diagram
```plantuml
@startuml
actor User
boundary "Floating Control Panel" as Panel
control "Extension Host" as Ext
entity "Kroki Engine" as Kroki

User -> Panel : Select Theme
Panel -> Ext : Update WebView State
Ext -> Kroki : Deflated Base64 Request
Kroki --> Ext : Transparent SVG
Ext --> Panel : Render Output
@enduml
```

### Mermaid Diagram
```mermaid
graph LR
    Markdown[Markdown Source] -->|Parsed by md-it| HTML[Rendered HTML]
    HTML -->|Mermaid Script| SVG[Inline SVG Render]
    SVG -->|Edge Headless| PDF[Vector PDF Export]
    style SVG fill:none,stroke:#42b883,stroke-width:2px;
```

---

## 3. Syntax Highlighting Themes

Below is some code to verify the syntax highlighting and independent code block themes (Github, VS Dark, Monokai, and Dracula):

```python
def generate_pdf(input_path, output_path):
    # Load configuration
    theme = "modern"
    page_size = "A4"
    margin = "normal"
    
    print(f"Exporting '{input_path}' to '{output_path}' using Edge Headless...")
    # Edge print command
    cmd = f'msedge --headless --print-to-pdf="{output_path}" "{input_path}"'
    return cmd
```

---

## 4. Manual Page Breaks

The horizontal divider line (`---`) above and below this section acts as a manual page break. 
In the preview screen, it is represented by a styled "PAGE BREAK" divider line. When you click **Export PDF**, it forces a clean physical page break in the output document.

---
