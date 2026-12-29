// Turns card text into page nodes. Text only ever becomes text nodes, never HTML.

/** An element with properties set and children added. */
export function make(tag, properties, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

const INLINE = /`([^`]+)`|\[([^\]]+)\]\(((?:https:|mailto:)[^)\s]+)\)/g;

/** A line's text, links and tags, as nodes and strings; strings become text nodes. */
function inline(line) {
  const parts = [];
  let end = 0;
  for (const match of line.matchAll(INLINE)) {
    const [all, tag, label, href] = match;
    parts.push(line.slice(end, match.index));
    parts.push(tag ? make('span', { className: 'tag', textContent: tag })
      : make('a', { href, target: '_blank', rel: 'noopener', textContent: label }));
    end = match.index + all.length;
  }
  return [...parts, line.slice(end)].filter((part) => part !== '');
}

/** The nodes for a card body. The markup is described in pkg/content/cards.blood. */
export function render(markup) {
  const nodes = [];
  let open = null; // The list or paragraph that the next line may join.
  for (const line of markup.split('\n')) {
    if (line.startsWith('- ')) {
      if (open?.tagName !== 'UL') nodes.push(open = make('ul', {}));
      open.append(make('li', {}, ...inline(line.slice(2))));
    } else if (line.startsWith('# ')) {
      nodes.push(make('h3', { textContent: line.slice(2) }));
      open = null;
    } else if (line === '') {
      open = null;
    } else if (open?.tagName === 'P') {
      open.append(make('br', {}), ...inline(line));
    } else {
      nodes.push(open = make('p', {}, ...inline(line)));
    }
  }
  return nodes;
}
