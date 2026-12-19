// Real React DOM harness; resolve the renderer and React from the calling package.
function createReactDomHarness(requireFromApp) {
  class HostNode {
    constructor(type, name, document) {
      Object.assign(this, { nodeType: type, nodeName: name, tagName: name,
        ownerDocument: document, parentNode: null, childNodes: [], attributes: {},
        namespaceURI: 'http://www.w3.org/1999/xhtml',
        style: { setProperty() {}, removeProperty() {} } });
    }
    appendChild(node) {
      node.parentNode?.removeChild(node);
      this.childNodes.push(node); node.parentNode = this; return node;
    }
    removeChild(node) {
      const index = this.childNodes.indexOf(node);
      if (index >= 0) this.childNodes.splice(index, 1);
      node.parentNode = null; return node;
    }
    insertBefore(node, reference) {
      node.parentNode?.removeChild(node);
      const index = this.childNodes.indexOf(reference);
      if (index < 0) return this.appendChild(node);
      this.childNodes.splice(index, 0, node); node.parentNode = this; return node;
    }
    get firstChild() { return this.childNodes[0] || null; }
    get nextSibling() {
      return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] || null;
    }
    setAttribute(key, value) { this.attributes[key] = String(value); }
    removeAttribute(key) { delete this.attributes[key]; }
    getAttribute(key) { return this.attributes[key] ?? null; }
    addEventListener() {}
    removeEventListener() {}
    contains(node) { return node === this || this.childNodes.some(child => child.contains(node)); }
    get textContent() {
      return this.nodeType === 3 ? this.nodeValue : this.childNodes.map(child => child.textContent).join('');
    }
    set textContent(text) {
      if (this.nodeType === 3) { this.nodeValue = String(text); return; }
      this.childNodes.forEach(child => { child.parentNode = null; });
      this.childNodes = [];
      if (text) this.appendChild(this.ownerDocument.createTextNode(String(text)));
    }
    getRootNode() { let node = this; while (node.parentNode) node = node.parentNode; return node; }
  }

  const document = new HostNode(9, '#document', null);
  document.ownerDocument = document;
  document.createElement = name => new HostNode(1, name.toUpperCase(), document);
  document.createElementNS = (_, name) => document.createElement(name);
  document.createTextNode = text => Object.assign(new HostNode(3, '#text', document), { nodeValue: text });
  document.documentElement = document.createElement('html');
  document.body = document.createElement('body');
  document.documentElement.appendChild(document.body);
  document.appendChild(document.documentElement);
  document.activeElement = document.body;
  const window = { document, Node: HostNode, HTMLElement: HostNode, HTMLIFrameElement: class {},
    addEventListener() {}, removeEventListener() {}, getSelection() { return null; }, location: { protocol: 'http:' } };
  document.defaultView = window;
  Object.assign(global, { window, document, HTMLElement: HostNode, Node: HostNode, IS_REACT_ACT_ENVIRONMENT: true });
  const React = requireFromApp('react');
  const { createRoot } = requireFromApp('react-dom/client');
  const { act } = React;

  async function flush(fn) {
    await act(async () => { fn?.(); for (let i = 0; i < 6; i++) await Promise.resolve(); });
  }
  function nodes(node, predicate) {
    return [...(predicate(node) ? [node] : []), ...node.childNodes.flatMap(child => nodes(child, predicate))];
  }
  return { React, createRoot, document, flush, nodes };
}
module.exports = { createReactDomHarness };
