const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { exec } = require('child_process');

function activate(context) {
    let disposable = vscode.commands.registerCommand('professionalMarkdown.openPreview', () => {
        const activeEditor = vscode.window.activeTextEditor;
        if (!activeEditor || activeEditor.document.languageId !== 'markdown') {
            vscode.window.showErrorMessage('Active document is not a Markdown file.');
            return;
        }

        const fileDir = path.dirname(activeEditor.document.fileName);
        const normalizedFileDir = normalizeDriveLetter(fileDir);

        const panel = vscode.window.createWebviewPanel(
            'professionalMarkdownPreview',
            `Preview: ${path.basename(activeEditor.document.fileName)}`,
            vscode.ViewColumn.Two,
            {
                enableScripts: true,
                retainContextWhenHidden: true, // Crucial: Keeps state in memory when switching tabs
                localResourceRoots: [
                    vscode.Uri.file(path.join(context.extensionPath, 'media')),
                    vscode.Uri.file(normalizedFileDir),
                    vscode.Uri.file(path.dirname(normalizedFileDir)),
                    vscode.Uri.file(path.dirname(path.dirname(normalizedFileDir)))
                ]
            }
        );

        // Load dependencies via Webview URIs
        const stylesPath = vscode.Uri.file(path.join(context.extensionPath, 'media', 'styles.css'));
        const stylesUri = panel.webview.asWebviewUri(stylesPath);

        const markdownItPath = vscode.Uri.file(path.join(context.extensionPath, 'media', 'markdown-it.min.js'));
        const markdownItUri = panel.webview.asWebviewUri(markdownItPath);

        const highlightPath = vscode.Uri.file(path.join(context.extensionPath, 'media', 'highlight.min.js'));
        const highlightUri = panel.webview.asWebviewUri(highlightPath);

        const mermaidPath = vscode.Uri.file(path.join(context.extensionPath, 'media', 'mermaid.min.js'));
        const mermaidUri = panel.webview.asWebviewUri(mermaidPath);

        // Setup in-memory state for this panel session
        let panelState = {
            theme: 'modern',
            codeTheme: 'github',
            mermaidTheme: 'default',
            pageSize: 'A4',
            margin: 'normal',
            textFont: 'default',
            textSize: 'default',
            headingFont: 'default',
            headingSize: 'default',
            docTitle: '',
            docAuthor: '',
            docDate: new Date().toISOString().split('T')[0],
            docCustomText: '',
            showHeader: 'none',
            showFooter: 'none',
            version: context.extension.packageJSON.version
        };

        function reloadWebviewHtml() {
            panel.webview.html = getWebviewContent(
                panelState,
                stylesUri,
                markdownItUri,
                highlightUri,
                mermaidUri
            );
        }

        function postHtmlUpdate() {
            const markdownText = activeEditor.document.getText();
            try {
                const { html, headings } = getHtmlAndHeadings(markdownText);
                const webviewHtml = resolveImageUris(html, activeEditor.document.fileName, panel.webview);
                panel.webview.postMessage({ 
                    command: 'updateHtml', 
                    html: webviewHtml,
                    headings: headings
                });
            } catch (err) {
                vscode.window.showErrorMessage("Error rendering markdown: " + err.message);
            }
        }

        // Run initial reload
        reloadWebviewHtml();

        // Sync scroll from Editor to Webview (Code -> Preview)
        let isSyncingEditor = false;
        const visibleRangeSubscription = vscode.window.onDidChangeTextEditorVisibleRanges(event => {
            if (isSyncingEditor) return;
            if (event.textEditor === activeEditor && panel.visible) {
                const line = event.visibleRanges[0].start.line;
                panel.webview.postMessage({ command: 'scrollToLine', line: line });
            }
        });

        // Update when text document changes (debounced by 800ms to keep typing lag-free)
        let throttleTimeout = null;
        const changeDocumentSubscription = vscode.workspace.onDidChangeTextDocument(e => {
            if (e.document === activeEditor.document) {
                if (throttleTimeout) {
                    clearTimeout(throttleTimeout);
                }
                throttleTimeout = setTimeout(() => {
                    postHtmlUpdate();
                }, 800);
            }
        });

        // Update when switching tabs back to this webview (visible becomes true)
        const viewStateSubscription = panel.onDidChangeViewState(e => {
            if (panel.visible) {
                postHtmlUpdate();
            }
        });

        panel.onDidDispose(() => {
            changeDocumentSubscription.dispose();
            viewStateSubscription.dispose();
            visibleRangeSubscription.dispose();
        });

        // Handle Webview actions
        panel.webview.onDidReceiveMessage(message => {
            if (message.command === 'exportPdf') {
                exportPdf(context.extensionPath, activeEditor.document.fileName, message.html, panelState.theme, panelState.pageSize, panelState.margin);
            } else if (message.command === 'webviewReady') {
                postHtmlUpdate();
            } else if (message.command === 'updateSettings') {
                panelState.theme = message.theme;
                panelState.codeTheme = message.codeTheme;
                panelState.mermaidTheme = message.mermaidTheme;
                panelState.pageSize = message.pageSize;
                panelState.margin = message.margin;
                panelState.textFont = message.textFont;
                panelState.textSize = message.textSize;
                panelState.headingFont = message.headingFont;
                panelState.headingSize = message.headingSize;
                panelState.docTitle = message.docTitle;
                panelState.docAuthor = message.docAuthor;
                panelState.docDate = message.docDate;
                panelState.docCustomText = message.docCustomText;
                panelState.showHeader = message.showHeader;
                panelState.showFooter = message.showFooter;
                reloadWebviewHtml();
            } else if (message.command === 'revealLine') {
                const line = message.line;
                if (activeEditor && vscode.window.activeTextEditor === activeEditor) {
                    const range = new vscode.Range(line, 0, line, 0);
                    isSyncingEditor = true;
                    activeEditor.revealRange(range, vscode.TextEditorRevealType.AtTop);
                    setTimeout(() => { isSyncingEditor = false; }, 150);
                }
            }
        });
    });

    context.subscriptions.push(disposable);
}

// Transparent PlantUML rendering via Kroki (uses deflateSync wrapper)
function getKrokiUrl(engine, code) {
    let formattedCode = code.trim();
    if (engine === 'plantuml') {
        if (!formattedCode.includes('@startuml')) {
            formattedCode = `@startuml\nskinparam backgroundcolor transparent\n${formattedCode}\n@enduml`;
        } else {
            formattedCode = formattedCode.replace('@startuml', '@startuml\nskinparam backgroundcolor transparent');
        }
    }
    // Kroki standard deflated zip (uses zlib.deflateSync with headers)
    const compressed = zlib.deflateSync(Buffer.from(formattedCode, 'utf8'));
    const base64 = compressed.toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    return `https://kroki.io/${engine}/svg/${base64}`;
}

function escapeHtml(unsafe) {
    return unsafe
         .replace(/&/g, "&amp;")
         .replace(/</g, "&lt;")
         .replace(/>/g, "&gt;")
         .replace(/"/g, "&quot;")
         .replace(/'/g, "&#039;");
}

function getWebviewContent(state, stylesUri, markdownItUri, highlightUri, mermaidUri) {
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Professional Markdown Preview</title>
    <link rel="stylesheet" href="${stylesUri}">
    <script src="${markdownItUri}"></script>
    <script src="${highlightUri}"></script>
    <script src="${mermaidUri}"></script>
    <script>
        // Injected State from Extension Host
        window.INITIAL_STATE = ${JSON.stringify(state)};
    </script>
</head>
<body class="theme-modern margin-normal code-theme-github">
    
    <!-- Collapsible Outlines Drawer (ToC Sidebar) -->
    <div class="toc-sidebar" id="tocSidebar">
        <div class="toc-sidebar-header">
            <h3>Outlines</h3>
            <button id="closeSidebarBtn">&times;</button>
        </div>
        <div class="toc-sidebar-content" id="tocSidebarContent">
            <!-- Sidebar ToC List loaded dynamically -->
        </div>
    </div>

    <!-- Floating Glassmorphism Controls Dashboard -->
    <div class="control-panel-container" id="controlPanel">
        <button class="panel-toggle-btn" id="panelToggleBtn" title="Document controls and settings">
            <svg viewBox="0 0 24 24"><path fill="currentColor" d="M12,15.5A3.5,3.5 0 0,1 8.5,12A3.5,3.5 0 0,1 12,8.5A3.5,3.5 0 0,1 15.5,12A3.5,3.5 0 0,1 12,15.5M19.43,12.97C19.47,12.65 19.5,12.33 19.5,12C19.5,11.67 19.47,11.34 19.43,11L21.54,9.37C21.73,9.22 21.78,8.95 21.66,8.73L19.66,5.27C19.54,5.05 19.27,4.96 19.05,5.05L16.56,6.05C16.04,5.66 15.47,5.34 14.86,5.08L14.48,2.42C14.44,2.18 14.24,2 14,2H10C9.76,2 9.56,2.18 9.52,2.42L9.14,5.08C8.53,5.34 7.96,5.66 7.44,6.05L4.95,5.05C4.73,4.96 4.46,5.05 4.34,5.27L2.34,8.73C2.21,8.95 2.27,9.22 2.46,9.37L4.57,11C4.53,11.34 4.5,11.67 4.5,12C4.5,11.67 4.53,11.34 4.57,11L2.46,9.37C2.27,9.22 2.21,8.95 2.34,8.73L4.34,5.27C4.46,5.05 4.73,4.96 4.46,5.05L7.44,6.05C7.96,5.66 8.53,5.34 9.14,5.08L9.52,2.42C9.56,2.18 9.76,2 10,2H14C14.24,2 14.44,2.18 14.48,2.42Z"/></svg>
            <span>Settings & Setup</span>
        </button>
        <div class="panel-content">
            <div class="panel-tabs">
                <button class="tab-btn active" data-tab="tab-styles">Styles</button>
                <button class="tab-btn" data-tab="tab-setup">Setup</button>
                <button class="tab-btn" data-tab="tab-info">Info</button>
            </div>
            
            <!-- Tab 1: Styles -->
            <div class="tab-content active" id="tab-styles">
                <div class="control-row">
                    <label for="themeSelect">Doc Theme</label>
                    <select id="themeSelect">
                        <option value="modern">Modern</option>
                        <option value="editorial">Editorial</option>
                        <option value="minimal">Minimal</option>
                        <option value="midnight">Midnight</option>
                        <option value="vue">Vue.js</option>
                    </select>
                </div>
                <div class="control-row">
                    <label for="codeThemeSelect">Code Theme</label>
                    <select id="codeThemeSelect">
                        <option value="github">Github Light</option>
                        <option value="vs2015">VS Dark</option>
                        <option value="monokai">Monokai</option>
                        <option value="dracula">Dracula</option>
                    </select>
                </div>
                <div class="control-row">
                    <label for="mermaidThemeSelect">Mermaid Theme</label>
                    <select id="mermaidThemeSelect">
                        <option value="default">Default</option>
                        <option value="neutral">Neutral</option>
                        <option value="forest">Forest</option>
                        <option value="dark">Dark</option>
                        <option value="vue">Vue.js</option>
                    </select>
                </div>
                <div class="control-row">
                    <label for="textFontSelect">Text Font</label>
                    <select id="textFontSelect">
                        <option value="default">Default</option>
                        <option value="Inter">Inter</option>
                        <option value="Segoe UI">Segoe UI</option>
                        <option value="Georgia">Georgia</option>
                        <option value="Arial">Arial</option>
                        <option value="monospace">Monospace</option>
                    </select>
                </div>
                <div class="control-row">
                    <label for="textSizeSelect">Text Size</label>
                    <select id="textSizeSelect">
                        <option value="default">Default</option>
                        <option value="13px">13px</option>
                        <option value="14px">14px</option>
                        <option value="15px">15px</option>
                        <option value="16px">16px</option>
                        <option value="17px">17px</option>
                        <option value="18px">18px</option>
                        <option value="20px">20px</option>
                    </select>
                </div>
                <div class="control-row">
                    <label for="headingFontSelect">Heading Font</label>
                    <select id="headingFontSelect">
                        <option value="default">Default</option>
                        <option value="Inter">Inter</option>
                        <option value="Segoe UI">Segoe UI</option>
                        <option value="Georgia">Georgia</option>
                        <option value="Arial">Arial</option>
                        <option value="monospace">Monospace</option>
                    </select>
                </div>
                <div class="control-row">
                    <label for="headingSizeSelect">Heading Size</label>
                    <select id="headingSizeSelect">
                        <option value="default">Default</option>
                        <option value="0.85">Compact</option>
                        <option value="1">Normal</option>
                        <option value="1.15">Large</option>
                        <option value="1.3">Huge</option>
                    </select>
                </div>
            </div>
            
            <!-- Tab 2: Setup -->
            <div class="tab-content" id="tab-setup">
                <div class="control-row">
                    <label for="pageSizeSelect">Paper</label>
                    <select id="pageSizeSelect">
                        <option value="A4">A4</option>
                        <option value="Letter">Letter</option>
                        <option value="Legal">Legal</option>
                    </select>
                </div>
                <div class="control-row">
                    <label for="marginSelect">Margins</label>
                    <select id="marginSelect">
                        <option value="compact">Compact</option>
                        <option value="normal">Normal</option>
                        <option value="generous">Generous</option>
                    </select>
                </div>
                <button id="toggleSidebarBtn" class="secondary-btn" style="margin-top: 8px;">Toggle Outlines</button>
                <button id="exportBtn" style="margin-top: 8px;">Export PDF</button>
            </div>

            <!-- Tab 3: Info -->
            <div class="tab-content" id="tab-info">
                <div class="control-row-col">
                    <label for="metaTitleInput">Doc Title</label>
                    <input type="text" id="metaTitleInput" placeholder="Document Title" />
                </div>
                <div class="control-row-col">
                    <label for="metaAuthorInput">Author</label>
                    <input type="text" id="metaAuthorInput" placeholder="Author Name" />
                </div>
                <div class="control-row-col">
                    <label for="metaDateInput">Date</label>
                    <input type="text" id="metaDateInput" placeholder="YYYY-MM-DD" />
                </div>
                <div class="control-row-col">
                    <label for="metaCustomInput">Custom Text</label>
                    <input type="text" id="metaCustomInput" placeholder="Confidential, Draft, etc." />
                </div>
                <div class="control-row">
                    <label for="showHeaderSelect">Show Header</label>
                    <select id="showHeaderSelect">
                        <option value="none">None</option>
                        <option value="show">Show</option>
                    </select>
                </div>
                <div class="control-row">
                    <label for="showFooterSelect">Show Footer</label>
                    <select id="showFooterSelect">
                        <option value="none">None</option>
                        <option value="show">Show</option>
                    </select>
                </div>
            </div>
            <div class="panel-version">v\${state.version || '1.1.3'}</div>
        </div>
    </div>
    
    <!-- Render Container -->
    <main class="document-pages">
        <section class="page page-portrait" id="preview-page">
            <header class="doc-header" id="docHeader">
                <span class="doc-header-left" id="headerLeft"></span>
                <span class="doc-header-right" id="headerRight"></span>
            </header>
            
            <div id="content"></div>
            
            <footer class="doc-footer" id="docFooter">
                <span class="doc-footer-left" id="footerLeft"></span>
                <span class="doc-footer-center" id="footerCenter"></span>
                <span class="doc-footer-right" id="footerRight"></span>
            </footer>
        </section>
    </main>
    <script>
        const vscode = acquireVsCodeApi();

        // Signal host that webview is ready to receive content
        vscode.postMessage({ command: 'webviewReady' });

        // Expand/Collapse control panel
        const controlPanel = document.getElementById('controlPanel');
        const panelToggleBtn = document.getElementById('panelToggleBtn');
        panelToggleBtn.addEventListener('click', () => {
            controlPanel.classList.toggle('expanded');
        });

        // Sidebar Toggle
        const tocSidebar = document.getElementById('tocSidebar');
        const toggleSidebarBtn = document.getElementById('toggleSidebarBtn');
        const closeSidebarBtn = document.getElementById('closeSidebarBtn');

        toggleSidebarBtn.addEventListener('click', () => {
            tocSidebar.classList.toggle('expanded');
            controlPanel.classList.remove('expanded'); // Auto collapse controls when sidebar opens
        });

        closeSidebarBtn.addEventListener('click', () => {
            tocSidebar.classList.remove('expanded');
        });

        // Dynamic classes updating
        const themeSelect = document.getElementById('themeSelect');
        const codeThemeSelect = document.getElementById('codeThemeSelect');
        const mermaidThemeSelect = document.getElementById('mermaidThemeSelect');
        const pageSizeSelect = document.getElementById('pageSizeSelect');
        const marginSelect = document.getElementById('marginSelect');
        const textFontSelect = document.getElementById('textFontSelect');
        const textSizeSelect = document.getElementById('textSizeSelect');
        const headingFontSelect = document.getElementById('headingFontSelect');
        const headingSizeSelect = document.getElementById('headingSizeSelect');

        // Document Metadata Inputs
        const metaTitleInput = document.getElementById('metaTitleInput');
        const metaAuthorInput = document.getElementById('metaAuthorInput');
        const metaDateInput = document.getElementById('metaDateInput');
        const metaCustomInput = document.getElementById('metaCustomInput');
        const showHeaderSelect = document.getElementById('showHeaderSelect');
        const showFooterSelect = document.getElementById('showFooterSelect');

        // Tab Switching Logic
        const tabButtons = document.querySelectorAll('.tab-btn');
        const tabContents = document.querySelectorAll('.tab-content');

        tabButtons.forEach(btn => {
            btn.addEventListener('click', () => {
                const targetTab = btn.getAttribute('data-tab');
                
                // Set active tab button
                tabButtons.forEach(b => b.classList.remove('active'));
                btn.classList.add('active');

                // Set active tab content
                tabContents.forEach(content => {
                    if (content.id === targetTab) {
                        content.classList.add('active');
                    } else {
                        content.classList.remove('active');
                    }
                });
            });
        });

        // Apply settings from INITIAL_STATE on load
        if (window.INITIAL_STATE) {
            themeSelect.value = window.INITIAL_STATE.theme || 'modern';
            codeThemeSelect.value = window.INITIAL_STATE.codeTheme || 'github';
            mermaidThemeSelect.value = window.INITIAL_STATE.mermaidTheme || 'default';
            pageSizeSelect.value = window.INITIAL_STATE.pageSize || 'A4';
            marginSelect.value = window.INITIAL_STATE.margin || 'normal';
            textFontSelect.value = window.INITIAL_STATE.textFont || 'default';
            textSizeSelect.value = window.INITIAL_STATE.textSize || 'default';
            headingFontSelect.value = window.INITIAL_STATE.headingFont || 'default';
            headingSizeSelect.value = window.INITIAL_STATE.headingSize || 'default';

            metaTitleInput.value = window.INITIAL_STATE.docTitle || '';
            metaAuthorInput.value = window.INITIAL_STATE.docAuthor || '';
            metaDateInput.value = window.INITIAL_STATE.docDate || '';
            metaCustomInput.value = window.INITIAL_STATE.docCustomText || '';
            showHeaderSelect.value = window.INITIAL_STATE.showHeader || 'none';
            showFooterSelect.value = window.INITIAL_STATE.showFooter || 'none';
        }

        let lastTheme = themeSelect.value;

        function updateClasses() {
            const theme = themeSelect.value;
            const codeTheme = codeThemeSelect.value;
            const margin = marginSelect.value;

            document.body.className = 'theme-' + theme + ' margin-' + margin + ' code-theme-' + codeTheme;
            
            // Set font overrides
            const textFont = textFontSelect.value;
            const textSize = textSizeSelect.value;
            const headingFont = headingFontSelect.value;
            const headingSize = headingSizeSelect.value;

            if (textFont === 'default') {
                document.body.style.removeProperty('--body-font-override');
            } else {
                document.body.style.setProperty('--body-font-override', textFont);
            }

            if (textSize === 'default') {
                document.body.style.removeProperty('--body-size-override');
            } else {
                document.body.style.setProperty('--body-size-override', textSize);
            }

            if (headingFont === 'default') {
                document.body.style.removeProperty('--heading-font-override');
            } else {
                document.body.style.setProperty('--heading-font-override', headingFont);
            }

            if (headingSize === 'default') {
                document.body.style.removeProperty('--heading-scale-override');
            } else {
                document.body.style.setProperty('--heading-scale-override', headingSize);
            }

            // Document Metadata headers/footers updating
            const showHeader = showHeaderSelect.value === 'show';
            const showFooter = showFooterSelect.value === 'show';

            if (showHeader) {
                document.body.classList.add('show-header');
                document.getElementById('headerLeft').innerText = metaTitleInput.value;
                document.getElementById('headerRight').innerText = metaDateInput.value;
            } else {
                document.body.classList.remove('show-header');
            }

            if (showFooter) {
                document.body.classList.add('show-footer');
                document.getElementById('footerLeft').innerText = metaAuthorInput.value;
                document.getElementById('footerCenter').innerText = metaCustomInput.value;
                document.getElementById('footerRight').innerText = "Page 1"; 
            } else {
                document.body.classList.remove('show-footer');
            }
        }

        // Run local styling mapping on load
        updateClasses();


        function handleSettingChange() {
            // Auto-align mermaid theme with midnight/vue if document theme dropdown changes
            const theme = themeSelect.value;
            let mermaidTheme = mermaidThemeSelect.value;
            if (theme !== lastTheme) {
                if (theme === 'midnight') {
                    mermaidTheme = 'dark';
                } else if (theme === 'vue') {
                    mermaidTheme = 'vue';
                } else {
                    mermaidTheme = 'default';
                }
                mermaidThemeSelect.value = mermaidTheme;
                lastTheme = theme;
            }

            // Post settings change to extension host to trigger full clean webview reload
            vscode.postMessage({
                command: 'updateSettings',
                theme: themeSelect.value,
                codeTheme: codeThemeSelect.value,
                mermaidTheme: mermaidThemeSelect.value,
                pageSize: pageSizeSelect.value,
                margin: marginSelect.value,
                textFont: textFontSelect.value,
                textSize: textSizeSelect.value,
                headingFont: headingFontSelect.value,
                headingSize: headingSizeSelect.value,
                docTitle: metaTitleInput.value,
                docAuthor: metaAuthorInput.value,
                docDate: metaDateInput.value,
                docCustomText: metaCustomInput.value,
                showHeader: showHeaderSelect.value,
                showFooter: showFooterSelect.value
            });
        }

        // Text inputs use blur/change listeners to avoid triggering reload on every keystroke
        metaTitleInput.addEventListener('change', handleSettingChange);
        metaAuthorInput.addEventListener('change', handleSettingChange);
        metaDateInput.addEventListener('change', handleSettingChange);
        metaCustomInput.addEventListener('change', handleSettingChange);

        themeSelect.addEventListener('change', handleSettingChange);
        codeThemeSelect.addEventListener('change', handleSettingChange);
        mermaidThemeSelect.addEventListener('change', handleSettingChange);
        pageSizeSelect.addEventListener('change', handleSettingChange);
        marginSelect.addEventListener('change', handleSettingChange);
        textFontSelect.addEventListener('change', handleSettingChange);
        textSizeSelect.addEventListener('change', handleSettingChange);
        headingFontSelect.addEventListener('change', handleSettingChange);
        headingSizeSelect.addEventListener('change', handleSettingChange);
        showHeaderSelect.addEventListener('change', handleSettingChange);
        showFooterSelect.addEventListener('change', handleSettingChange);

        // Receive content from Extension Host
        window.addEventListener('message', event => {
            const message = event.data;
            if (message.command === 'updateHtml') {
                document.getElementById('content').innerHTML = message.html;
                
                // Build Sidebar outline ToC
                buildSidebarOutlines(message.headings);

                 // Initialize Mermaid
                if (window.mermaid) {
                    const mermaidTheme = document.getElementById('mermaidThemeSelect').value;

                    // Prep each diagram node text before initialization
                    document.querySelectorAll('.mermaid').forEach(el => {
                        let src = el.getAttribute('data-source') || el.innerText;
                        
                        if (!el.getAttribute('data-source')) {
                            el.setAttribute('data-source', src);
                        } else {
                            src = el.getAttribute('data-source');
                        }

                        const hasInlineConfig = /%%\s*\{\s*init\s*:/i.test(src);

                        if (!hasInlineConfig && mermaidTheme === 'vue') {
                            const vueInit = \`%%{init: {
                                "theme": "base",
                                "themeVariables": {
                                    "background": "transparent",
                                    "primaryColor": "#42b883",
                                    "primaryTextColor": "#ffffff",
                                    "primaryBorderColor": "#35495e",
                                    "lineColor": "#42b883",
                                    "secondaryColor": "#35495e",
                                    "tertiaryColor": "#f6f8fa",
                                    "mainBkg": "#f6f8fa",
                                    "actorBkg": "#42b883",
                                    "actorTextColor": "#ffffff",
                                    "actorBorderColor": "#35495e",
                                    "actorLineColor": "#42b883",
                                    "signalColor": "#35495e",
                                    "signalLineColor": "#42b883",
                                    "signalTextColor": "#35495e",
                                    "labelBoxBkgColor": "#f6f8fa",
                                    "labelBoxBorderColor": "#42b883",
                                    "labelTextColor": "#35495e",
                                    "loopLimitColor": "#42b883",
                                    "textColor": "#35495e"
                                }
                            }}%%\\n\`;
                            el.innerText = vueInit + src;
                        } else {
                            el.innerText = src;
                        }
                    });

                    let initConfig = {
                        startOnLoad: false,
                        theme: mermaidTheme === 'vue' ? 'default' : mermaidTheme,
                        themeVariables: {
                            background: 'transparent'
                        }
                    };

                    window.mermaid.initialize(initConfig);
                    window.mermaid.init(undefined, document.querySelectorAll('.mermaid'));
                }

                // Restore scroll position after content loading is complete and heights are established
                const prevState = vscode.getState();
                if (prevState && typeof prevState.scrollTop === 'number') {
                    window.scrollTo(0, prevState.scrollTop);
                }
            } else if (message.command === 'scrollToLine') {
                const line = message.line;
                let closestEl = null;
                let closestDiff = Infinity;
                document.querySelectorAll('[data-line]').forEach(el => {
                    const elLine = parseInt(el.getAttribute('data-line'), 10);
                    const diff = Math.abs(elLine - line);
                    if (diff < closestDiff) {
                        closestDiff = diff;
                        closestEl = el;
                    }
                });

                if (closestEl) {
                    isSyncingScroll = true;
                    closestEl.scrollIntoView({ behavior: 'auto', block: 'start' });
                    setTimeout(() => { isSyncingScroll = false; }, 150);
                }
            }
        });

        function buildSidebarOutlines(headings) {
            const container = document.getElementById('tocSidebarContent');
            if (!headings || headings.length === 0) {
                container.innerHTML = '<p style="font-size:12px;opacity:0.6;padding:16px;">No outlines found.</p>';
                return;
            }

            let html = '<ul class="toc-sidebar-list">';
            for (const h of headings) {
                html += '<li><a href="#' + h.id + '" class="toc-sidebar-link level-' + h.level + '">' + h.text + '</a></li>';
            }
            html += '</ul>';
            container.innerHTML = html;

            // Heading smooth-scroll listener
            container.querySelectorAll('.toc-sidebar-link').forEach(link => {
                link.addEventListener('click', e => {
                    e.preventDefault();
                    const targetId = link.getAttribute('href').substring(1);
                    const el = document.getElementById(targetId);
                    if (el) {
                        el.scrollIntoView({ behavior: 'smooth' });
                    }
                });
            });
        }

        // Scroll listener for inline document ToC links
        document.getElementById('content').addEventListener('click', e => {
            if (e.target.classList.contains('toc-link') || e.target.closest('.toc-link')) {
                e.preventDefault();
                const link = e.target.classList.contains('toc-link') ? e.target : e.target.closest('.toc-link');
                const targetId = link.getAttribute('href').substring(1);
                const el = document.getElementById(targetId);
                if (el) {
                    el.scrollIntoView({ behavior: 'smooth' });
                }
            }
        });

        // Export PDF
        document.getElementById('exportBtn').addEventListener('click', () => {
            vscode.postMessage({
                command: 'exportPdf',
                html: document.documentElement.outerHTML,
                theme: themeSelect.value,
                pageSize: pageSizeSelect.value,
                margin: marginSelect.value
            });
        });

        // Bidirectional sync scroll back to VS Code text editor
        let isSyncingScroll = false;
        let scrollTimeout;

        window.addEventListener('scroll', () => {
            // Save state for scroll-restoring on theme change reloads
            vscode.setState({ scrollTop: window.scrollY });

            if (isSyncingScroll) return;
            clearTimeout(scrollTimeout);
            scrollTimeout = setTimeout(() => {
                const elements = document.querySelectorAll('[data-line]');
                let topEl = null;
                let minDistance = Infinity;

                elements.forEach(el => {
                    const rect = el.getBoundingClientRect();
                    const distance = Math.abs(rect.top - 80);
                    if (rect.top <= window.innerHeight && rect.bottom >= 0 && distance < minDistance) {
                        minDistance = distance;
                        topEl = el;
                    }
                });

                if (topEl) {
                    const line = parseInt(topEl.getAttribute('data-line'), 10);
                    vscode.postMessage({ command: 'revealLine', line: line });
                }
            }, 100);
        });
    </script>
</body>
</html>`;
}

function normalizeDriveLetter(pathStr) {
    if (pathStr && pathStr.length > 1 && pathStr[1] === ':') {
        return pathStr[0].toUpperCase() + pathStr.substring(1);
    }
    return pathStr;
}

function resolveImageUris(html, markdownFilePath, webview) {
    if (!markdownFilePath || !webview) return html;
    const baseDir = normalizeDriveLetter(path.dirname(markdownFilePath));

    // Resolves both markdown images and raw HTML image tags (handles spacing and optional quotes)
    return html.replace(/(<img\b[^>]*\bsrc\s*=\s*["']?)([^"'\s>]+)(["']?)/gi, (match, prefix, imgPath, suffix) => {
        if (imgPath.startsWith('http://') || imgPath.startsWith('https://') || imgPath.startsWith('data:')) {
            return match;
        }
        try {
            const absolutePath = normalizeDriveLetter(path.resolve(baseDir, imgPath));
            const webviewUri = webview.asWebviewUri(vscode.Uri.file(absolutePath)).toString();
            return prefix + webviewUri + suffix;
        } catch (e) {
            return match;
        }
    });
}

function exportPdf(extensionPath, markdownFilePath, htmlContent, theme, pageSize, margin) {
    vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: "Exporting PDF...",
        cancellable: false
    }, async (progress) => {
        const tempHtmlFile = path.join(path.dirname(markdownFilePath), `~temp_export_${Date.now()}.html`);
        const pdfFilePath = markdownFilePath.replace(/\.md$/i, '.pdf');

        // Inline CSS and strip script tags
        let processedHtml = htmlContent;
        try {
            const stylesPath = path.join(extensionPath, 'media', 'styles.css');
            const cssContent = fs.readFileSync(stylesPath, 'utf8');
            processedHtml = htmlContent.replace(/<link\s+rel="stylesheet"\s+href="[^"]+">/gi, `<style>${cssContent}</style>`);
        } catch (e) {
            vscode.window.showWarningMessage(`Could not inline CSS: ${e.message}`);
        }
        processedHtml = processedHtml.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '');

        // Replace Webview URIs back to file:// URIs for Edge to read local images
        processedHtml = processedHtml.replace(/https:\/\/file%2B\.vscode-resource\.vscode-cdn\.net\/([^"' >]+)/gi, (match, pathPart) => {
            return 'file:///' + decodeURIComponent(pathPart);
        });
        processedHtml = processedHtml.replace(/vscode-resource:\/\/file\/\/\/([^"' >]+)/gi, (match, pathPart) => {
            return 'file:///' + decodeURIComponent(pathPart);
        });
        processedHtml = processedHtml.replace(/vscode-resource:\/\/([^"' >]+)/gi, (match, pathPart) => {
            return 'file:///' + decodeURIComponent(pathPart);
        });

        // Write the processed HTML source
        fs.writeFileSync(tempHtmlFile, processedHtml, 'utf8');

        // Locate Edge / Chrome / Chromium cross-platform
        const browserPath = findChromiumBrowser();

        // Print to PDF CLI arguments (strips filenames, URLs and headers/footers)
        const cmd = `${browserPath} --headless --disable-gpu --no-header-footer --print-to-pdf="${pdfFilePath}" "${tempHtmlFile}"`;

        return new Promise((resolve) => {
            exec(cmd, (err, stdout, stderr) => {
                // Cleanup temp file
                try {
                    fs.unlinkSync(tempHtmlFile);
                } catch (_) {}

                if (err) {
                    vscode.window.showErrorMessage(`Failed to export PDF: ${err.message}`);
                } else {
                    vscode.window.showInformationMessage(`Successfully exported PDF to ${pdfFilePath}`);
                    
                    // Open the file after export
                    const openCmd = `start "" "${pdfFilePath}"`;
                    exec(openCmd);
                }
                resolve();
            });
        });
    });
}

// Node.js Markdown parsing core
let mdParser = null;
function getHtmlAndHeadings(markdownText) {
    if (!mdParser) {
        const markdownit = require('markdown-it');
        const hljs = require('highlight.js');
        
        mdParser = markdownit({
            html: true,
            linkify: true,
            highlight: function (str, lang) {
                if (lang && hljs) {
                    try {
                        return hljs.highlight(str, { language: lang }).value;
                    } catch (__) {}
                }
                return '';
            }
        });

        // Custom plugin to inject source line numbers (data-line) into block elements
        mdParser.core.ruler.push('source_lines', function (state) {
            state.tokens.forEach(token => {
                if (token.map && token.nesting >= 0) {
                    const line = token.map[0];
                    let attrs = token.attrs || [];
                    attrs.push(['data-line', line.toString()]);
                    token.attrs = attrs;
                }
            });
            return true;
        });

        // Override diagram blocks
        const defaultFence = mdParser.renderer.rules.fence;
        mdParser.renderer.rules.fence = function (tokens, idx, options, env, self) {
            const token = tokens[idx];
            const lang = token.info ? token.info.trim().toLowerCase() : '';
            const code = token.content;

            if (lang === 'plantuml') {
                const url = getKrokiUrl('plantuml', code);
                return `<div class="plantuml"><img src="${url}" alt="PlantUML Diagram" /></div>`;
            } else if (lang === 'mermaid') {
                return `<div class="mermaid" data-source="${escapeHtml(code)}">${escapeHtml(code)}</div>`;
            }

            return defaultFence(tokens, idx, options, env, self);
        };
    }

    // 1. Initial compilation to HTML
    let html = mdParser.render(markdownText);

    // 2. Parse and assign heading anchors / Outline indices
    let headings = [];
    let idCounts = {};
    html = html.replace(/<h([1-3])\b([^>]*)>([\s\S]*?)<\/h\1>/g, (match, level, attrs, text) => {
        const cleanText = text.replace(/<[^>]*>/g, '').trim();
        let id = cleanText.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
        if (!id) id = 'heading';
        if (idCounts[id]) {
            idCounts[id]++;
            id = `${id}-${idCounts[id]}`;
        } else {
            idCounts[id] = 1;
        }
        headings.push({ level: parseInt(level), text: cleanText, id: id });
        return `<h${level} id="${id}" ${attrs}>${text}</h${level}>`;
    });

    // 3. Auto-generate and replace inline ToC placeholder
    const tocHtml = buildTocHtml(headings);
    html = html.replace(/\[TOC\]|<!-- toc -->/gi, tocHtml);

    // 4. Parse Callouts (GitHub Note, Important, Warning, Tip, Caution)
    html = html.replace(/<blockquote>([\s\S]*?)<\/blockquote>/g, (match, inner) => {
        const calloutMatch = inner.match(/^\s*<p>\s*\[!(NOTE|IMPORTANT|WARNING|TIP|CAUTION)\]([\s\S]*)$/i);
        if (calloutMatch) {
            const type = calloutMatch[1].toUpperCase();
            const rest = calloutMatch[2];
            return `<div class="callout callout-${type.toLowerCase()}"><div class="callout-title">${type}</div><div class="callout-content"><p>${rest}</div>`;
        }
        return match;
    });

    // 5. Convert Horizontal Rules (---) to Page Breaks
    html = html.replace(/<hr>/g, '<div class="page-break"></div>');

    return { html, headings };
}

function buildTocHtml(headings) {
    if (headings.length === 0) return '';
    let tocHtml = '<div class="toc-container"><div class="toc-header">Table of Contents</div><ul class="toc-list">';
    let currentLevel = 1;
    for (const h of headings) {
        if (h.level > currentLevel) {
            tocHtml += '<ul>'.repeat(h.level - currentLevel);
        } else if (h.level < currentLevel) {
            tocHtml += '</ul>'.repeat(currentLevel - h.level);
        }
        currentLevel = h.level;
        tocHtml += `<li><a href="#${h.id}" class="toc-link">${escapeHtml(h.text)}</a></li>`;
    }
    if (currentLevel > 1) {
        tocHtml += '</ul>'.repeat(currentLevel - 1);
    }
    tocHtml += '</ul></div>';
    return tocHtml;
}

function findChromiumBrowser() {
    const platform = process.platform;
    
    if (platform === 'win32') {
        const paths = [
            'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
        ];
        for (const p of paths) {
            if (fs.existsSync(p)) return `"${p}"`;
        }
        return 'msedge'; // fallback to environment PATH
    } else if (platform === 'darwin') { // macOS
        const paths = [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium'
        ];
        for (const p of paths) {
            if (fs.existsSync(p)) return `"${p}"`;
        }
        return '"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"';
    } else { // Linux
        const paths = [
            '/usr/bin/google-chrome',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/chrome',
            '/snap/bin/chromium'
        ];
        for (const p of paths) {
            if (fs.existsSync(p)) return p;
        }
        return 'google-chrome'; // fallback to environment PATH
    }
}

module.exports = {
    activate,
    deactivate: () => {}
};
