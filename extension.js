const vscode = require('vscode');

let decorationTypes = new Map();
let enabled = true;
let todoTreeProvider;

function activate(context) {
  todoTreeProvider = new TodoTreeProvider();

  const treeView = vscode.window.createTreeView('todoHighlighterView', {
    treeDataProvider: todoTreeProvider,
    showCollapseAll: true,
  });

  // Create decoration types from config
  updateDecorationTypes();

  // Highlight on open and change
  if (vscode.window.activeTextEditor) {
    highlightEditor(vscode.window.activeTextEditor);
  }

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor(editor => {
      if (editor) highlightEditor(editor);
    }),
    vscode.workspace.onDidChangeTextDocument(event => {
      const editor = vscode.window.activeTextEditor;
      if (editor && event.document === editor.document) {
        highlightEditor(editor);
      }
    }),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('todoHighlighter')) {
        updateDecorationTypes();
        if (vscode.window.activeTextEditor) {
          highlightEditor(vscode.window.activeTextEditor);
        }
        todoTreeProvider.refresh();
      }
    }),
    vscode.commands.registerCommand('todoHighlighter.refresh', () => {
      todoTreeProvider.refresh();
      if (vscode.window.activeTextEditor) {
        highlightEditor(vscode.window.activeTextEditor);
      }
    }),
    vscode.commands.registerCommand('todoHighlighter.toggleHighlight', () => {
      enabled = !enabled;
      if (vscode.window.activeTextEditor) {
        if (enabled) {
          highlightEditor(vscode.window.activeTextEditor);
        } else {
          clearHighlights(vscode.window.activeTextEditor);
        }
      }
      vscode.window.showInformationMessage(
        `TODO Highlighting ${enabled ? 'enabled' : 'disabled'}`
      );
    }),
    treeView,
  );

  // Initial workspace scan
  todoTreeProvider.refresh();
}

function getKeywords() {
  return vscode.workspace.getConfiguration('todoHighlighter').get('keywords') || [];
}

function updateDecorationTypes() {
  // Dispose old decorations
  for (const dt of decorationTypes.values()) dt.dispose();
  decorationTypes.clear();

  for (const kw of getKeywords()) {
    decorationTypes.set(kw.text, vscode.window.createTextEditorDecorationType({
      color: kw.color,
      backgroundColor: kw.backgroundColor,
      fontWeight: 'bold',
      borderRadius: '3px',
      overviewRulerColor: kw.color,
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    }));
  }
}

function highlightEditor(editor) {
  if (!enabled) return;

  const text = editor.document.getText();
  const keywords = getKeywords();

  for (const kw of keywords) {
    const ranges = [];
    const regex = new RegExp(`\\b(${escapeRegex(kw.text)})(\\s*[:!]|\\b)`, 'gi');
    let match;

    while ((match = regex.exec(text))) {
      const startPos = editor.document.positionAt(match.index);
      const endPos = editor.document.positionAt(match.index + match[1].length);
      ranges.push(new vscode.Range(startPos, endPos));
    }

    const dt = decorationTypes.get(kw.text);
    if (dt) editor.setDecorations(dt, ranges);
  }
}

function clearHighlights(editor) {
  for (const dt of decorationTypes.values()) {
    editor.setDecorations(dt, []);
  }
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Tree View Provider
class TodoTreeProvider {
  constructor() {
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
    this._results = new Map(); // keyword -> [{file, line, text}]
  }

  refresh() {
    this._scanWorkspace().then(() => {
      this._onDidChangeTreeData.fire();
    });
  }

  async _scanWorkspace() {
    this._results.clear();
    const keywords = getKeywords();
    if (!keywords.length) return;

    const config = vscode.workspace.getConfiguration('todoHighlighter');
    const excludes = config.get('exclude') || [];
    const maxFiles = config.get('maxFiles') || 500;
    const excludePattern = excludes.length ? `{${excludes.join(',')}}` : undefined;

    const files = await vscode.workspace.findFiles('**/*', excludePattern, maxFiles);

    for (const kw of keywords) {
      this._results.set(kw.text, []);
    }

    for (const file of files) {
      try {
        const doc = await vscode.workspace.openTextDocument(file);
        const text = doc.getText();

        for (const kw of keywords) {
          const regex = new RegExp(`\\b${escapeRegex(kw.text)}\\b.*`, 'gi');
          let match;
          while ((match = regex.exec(text))) {
            const pos = doc.positionAt(match.index);
            const lineText = doc.lineAt(pos.line).text.trim();
            this._results.get(kw.text).push({
              file: file,
              line: pos.line,
              text: lineText,
              keyword: kw.text,
            });
          }
        }
      } catch {
        // Skip binary/unreadable files
      }
    }
  }

  getTreeItem(element) {
    return element;
  }

  getChildren(element) {
    if (!element) {
      // Root: keyword categories
      const items = [];
      for (const [keyword, entries] of this._results) {
        if (entries.length > 0) {
          const kw = getKeywords().find(k => k.text === keyword);
          const item = new vscode.TreeItem(
            `${keyword} (${entries.length})`,
            vscode.TreeItemCollapsibleState.Collapsed
          );
          item.contextValue = 'keyword';
          item.iconPath = new vscode.ThemeIcon('circle-filled', new vscode.ThemeColor('charts.yellow'));
          item._keyword = keyword;
          items.push(item);
        }
      }

      if (items.length === 0) {
        const empty = new vscode.TreeItem('No TODOs found');
        empty.iconPath = new vscode.ThemeIcon('check');
        return [empty];
      }

      return items;
    }

    // Child: individual TODOs
    if (element._keyword) {
      const entries = this._results.get(element._keyword) || [];
      return entries.map(entry => {
        const relativePath = vscode.workspace.asRelativePath(entry.file);
        const item = new vscode.TreeItem(
          `${relativePath}:${entry.line + 1}`,
          vscode.TreeItemCollapsibleState.None
        );
        item.description = entry.text.substring(0, 80);
        item.tooltip = entry.text;
        item.command = {
          command: 'vscode.open',
          title: 'Open',
          arguments: [
            entry.file,
            { selection: new vscode.Range(entry.line, 0, entry.line, 0) }
          ],
        };
        item.iconPath = new vscode.ThemeIcon('comment');
        return item;
      });
    }

    return [];
  }
}

function deactivate() {
  for (const dt of decorationTypes.values()) dt.dispose();
  decorationTypes.clear();
}

module.exports = { activate, deactivate };
