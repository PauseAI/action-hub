import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import Markdown from './Markdown'

describe('Markdown', () => {
  it('shows headings, lists, checklists, tables, quotes, code and links', () => {
    render(
      <Markdown
        text={[
          '# One',
          '## Two',
          '### Three',
          '#### Four',
          '##### Five',
          '###### Six',
          '- [x] Read the draft',
          '- [ ] Write in',
          '',
          '3. Third step',
          '',
          '- A point',
          '',
          '> Said by the ministry',
          '',
          '---',
          '',
          '```',
          'Dear ministry',
          '```',
          '',
          '| Who | What |',
          '| --- | --- |',
          '| Lead | Sends it |',
          '',
          '[The form](https://example.org/form)',
        ].join('\n')}
      />,
    )
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'One',
      'Two',
    ])
    expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual([
      'Three',
      'Four',
      'Five',
      'Six',
    ])
    expect(
      screen.getAllByRole<HTMLInputElement>('checkbox').map((c) => [c.checked, c.disabled]),
    ).toEqual([
      [true, true],
      [false, true],
    ])
    expect(screen.getByText('Third step').closest('ol')).toHaveAttribute('start', '3')
    expect(screen.getByText('A point').closest('ul')).toHaveClass('list-disc')
    expect(screen.getByText('Said by the ministry').closest('blockquote')).toBeInTheDocument()
    expect(screen.getByRole('separator')).toBeInTheDocument()
    expect(screen.getByText('Dear ministry').closest('pre')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Who' })).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'Sends it' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'The form' })).toHaveAttribute(
      'href',
      'https://example.org/form',
    )
  })

  it('shows HTML as typed, and drops images and links that would run script', () => {
    const { container } = render(
      <Markdown
        text={
          'Dear <MP name>, <script>alert(1)</script><b>bold</b> ![x](https://example.org/x.png) [go](javascript:alert(1))'
        }
      />,
    )
    expect(container.querySelector('script, b, img')).toBeNull()
    expect(container).toHaveTextContent('Dear <MP name>, <script>alert(1)</script><b>bold</b>')
    expect(screen.getByText('go')).not.toHaveAttribute('href', expect.stringContaining('script'))
  })
})
