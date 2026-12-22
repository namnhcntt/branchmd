import { noteText, type Doc } from './parse.ts'

const fold = (text: string) => text.normalize('NFC').toLocaleLowerCase()

/** Ids of the nodes whose title, note or callouts contain `query`, in document order. */
export function searchNodes(doc: Doc, query: string): string[] {
  const wanted = fold(query)
  if (!wanted.trim()) return []
  return [...doc.nodes.values()]
    .filter((node) => node.type !== 'root' &&
      [node.text, noteText(doc, node), ...node.callouts.flatMap((c) => [c.header, c.text])]
        .some((text) => fold(text).includes(wanted)))
    .map((node) => node.id)
}
