import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {slugOf, targetOf, textOf, tidy, type Part} from '../helm/markdown.ts'

const text = (value: string): Part => ({type: 'text', value})

describe('the document of a chart', () => {
    it('never draws the HTML in it, and loses no word that only looks like a tag', () => {
        assert.deepEqual(['<namespace>', '<string>', '<p align="center">', '</details>', '<!-- a note -->', '<img src="https://example.org/a.png" onerror="alert(1)">', '<script>alert(1)</script>', '<b>bold</b> for <release>'].map(textOf),
            ['<namespace>', '<string>', '', '', '', '', '', 'bold for <release>'])
        const document: Part = {type: 'root', children: [
            {type: 'html', value: '<!-- generated -->'}, {type: 'html', value: '<div>\n  About\n</div>'},
            {type: 'paragraph', children: [text('helm install '), {type: 'html', value: '<release>'}, {type: 'html', value: '<br/>'}, text('done')]}
        ]}
        tidy()(document)
        assert.deepEqual(document.children, [
            {type: 'paragraph', children: [text('About')]},
            {type: 'paragraph', children: [text('helm install '), text('<release>'), {type: 'break', children: undefined}, text('done')].map((part: Part) => ({...part, children: undefined}))}
        ].map((part: Part) => ({...part, children: part.children!.map((child: Part) => ({...child, children: undefined}))})))
    })

    it('leads links to another site or to a heading, and nowhere else', () => {
        assert.deepEqual(['https://cert-manager.io/docs', '#Configuration', '#', 'docs/more.md', '../README.md', 'javascript:alert(1)', 'data:text/html,x', undefined].map(targetOf),
            [{outside: 'https://cert-manager.io/docs'}, {heading: 'readme-configuration'}, undefined, undefined, undefined, undefined, undefined, undefined])
    })

    it('names the headings as the links in it do', () => {
        assert.deepEqual(['Installing the Chart', 'From 70.x to 71.x', '`crds.enabled` ~ `bool`', '参数'].map(slugOf), ['installing-the-chart', 'from-70x-to-71x', 'crdsenabled--bool', '参数'])
        const heading = (): Part => ({type: 'heading', children: [text('Usage')]})
        const document: Part = {type: 'root', children: [heading(), heading()]}
        tidy()(document)
        assert.deepEqual(document.children!.map(({data}: Part) => data?.hProperties?.id), ['readme-usage', 'readme-usage-1'])
    })
})
