// Updates an element to match new HTML while keeping the nodes that are already
// there. The info card re-renders several times a second as time passes, and
// replacing its nodes would throw away keyboard focus, text selection and scroll.

export function morph(parent: Element, html: string): void {
  const template = document.createElement("template");
  template.innerHTML = html;
  syncChildren(parent, template.content);
}

const keyOf = (node: Node) => (node instanceof HTMLElement ? node.dataset.key : undefined);

/** Children with a `data-key` follow their key when a list shifts; the rest match by position. */
function syncChildren(old: ParentNode & Node, next: ParentNode & Node): void {
  const wanted = [...next.childNodes];
  const keys = new Set(wanted.map(keyOf));
  const keyed = new Map<string, Node>();
  for (const child of [...old.childNodes]) {
    const key = keyOf(child);
    if (key === undefined) continue;
    // Removed first, so the ones that stay don't have to move (moving drops focus).
    if (keys.has(key)) keyed.set(key, child);
    else child.remove();
  }

  let cursor: ChildNode | null = old.firstChild;
  for (const node of wanted) {
    const key = keyOf(node);
    const match = key === undefined ? (cursor && keyOf(cursor) === undefined ? cursor : null) : keyed.get(key) ?? null;
    if (!match || match.nodeName !== node.nodeName) {
      old.insertBefore(node, cursor);
      continue;
    }
    if (match === cursor) cursor = cursor.nextSibling;
    else old.insertBefore(match, cursor);
    syncNode(match, node);
  }
  while (cursor) {
    const following: ChildNode | null = cursor.nextSibling;
    cursor.remove();
    cursor = following;
  }
}

function syncNode(old: Node, next: Node): void {
  if (!(old instanceof Element) || !(next instanceof Element)) {
    if (old.nodeValue !== next.nodeValue) old.nodeValue = next.nodeValue;
    return;
  }
  for (const { name } of [...old.attributes]) if (!next.hasAttribute(name)) old.removeAttribute(name);
  for (const { name, value } of [...next.attributes]) {
    if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  }
  syncChildren(old, next);
}
