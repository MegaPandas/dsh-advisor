// Run node scripts/readme-images.mjs to regenerate the diagrams for both READMEs.
import { mkdirSync, writeFileSync } from 'node:fs'

const output = new URL('../docs/images/', import.meta.url)
mkdirSync(output, { recursive: true })

function diagram(name, language, height, title, body) {
  const suffix = language === 'en' ? '' : '.' + language
  writeFileSync(new URL(name + suffix + '.svg', output), `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="${height}" viewBox="0 0 960 ${height}" xml:lang="${language}" role="img" aria-labelledby="title">
  <title id="title">${title}</title>
  <g font-family="Arial, Noto Sans CJK SC, sans-serif" text-anchor="middle" stroke-linejoin="round" stroke-linecap="round">
${body.replace(/^ +$/gm, '')}
  </g>
</svg>
`)
}

function label(x, y, text, color, size, weight = 400) {
  return `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" font-weight="${weight}">${text}</text>`
}

function model(x, color, face, symbol) {
  return `<g transform="translate(${x} 123)" stroke="${color}" stroke-width="2">
      <circle r="88" fill="url(#halo)" stroke="none"/>
      <circle r="76" fill="none" stroke-opacity=".32" stroke-dasharray="2 8"/>
      <path d="M-53 14 0-14 53 14V27L0 55-53 27Z" fill="#172343"/>
      <path d="M-53 14 0 42 53 14M0 42V55" fill="none"/>
      <path d="M-53 -5 0-33 53-5V7L0 35-53 7Z" fill="${face}"/>
      <path d="M-53 -5 0 23 53-5M0 23V35" fill="none"/>
      <path d="M-53 -24 0-52 53-24V-12L0 16-53-12Z" fill="${face}"/>
      <path d="M-53 -24 0-52 53-24 0 4Z" fill="${color}"/>
      <path d="${symbol}" fill="#111b36" stroke="none"/>
    </g>`
}

function overview(zh) {
  const names = zh ? ['用户', '主模型', '顾问模型', '只读工具'] : ['User', 'Primary model', 'Advisor', 'Read-only tools']
  const links = zh ? ['请求', '问题', '建议', '查证'] : ['Request', 'Question', 'Advice', 'Checks']
  return `    <defs>
      <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="10" cy="10" r="1" fill="#859bd6" opacity=".18"/></pattern>
      <radialGradient id="halo"><stop stop-color="#687dec" stop-opacity=".38"/><stop offset="1" stop-color="#687dec" stop-opacity="0"/></radialGradient>
    </defs>
    <rect width="960" height="284" rx="20" fill="#101932"/>
    <rect width="960" height="284" rx="20" fill="url(#grid)"/>
    <g fill="none" stroke-width="2" stroke="#90bfff">
      <path d="M158 123H245m-7-6 7 6-7 6M406 103H554m-7-6 7 6-7 6"/>
      <path stroke="#c1a8ff" d="M554 143H406m7-6-7 6 7 6M715 123H802m-7-6 7 6-7 6"/>
    </g>
    ${label(201, 108, links[0], '#bcd8ff', 18)}
    ${label(480, 87, links[1], '#bcd8ff', 18)}
    ${label(480, 173, links[2], '#d4c0ff', 18)}
    ${label(759, 108, links[3], '#d4c0ff', 18)}
    <g stroke="#9bcbff" stroke-width="3" fill="#192d51">
      <circle cx="110" cy="123" r="37"/>
      <circle cx="110" cy="114" r="10"/>
      <path d="M91 141C93 122 127 122 129 141" fill="none"/>
    </g>
    ${model(330, '#83c6ff', '#285aa0', 'M-21-24 0-35 21-24 0-13ZM-9-24 0-19 9-24 0-29Z')}
    ${model(630, '#c5a7ff', '#6546ab', 'M0-42Q3-26 28-24Q3-22 0-6Q-3-22-28-24Q-3-26 0-42Z')}
    <g transform="translate(850 123)" stroke="#c5a7ff" stroke-width="3">
      <path d="M-32 23V-25H-9L0-16H31V23Z" fill="#493a79"/>
      <path d="M-32 23-25-7H38L31 23Z" fill="#29234f"/>
      <path d="M-5 8H14" stroke="#eee5ff"/>
    </g>
    ${names.map((name, i) => label([110, 330, 630, 850][i], 232, name, '#f3f6ff', 21, 700)).join('\n    ')}
    ${label(850, 259, 'read · grep · glob', '#d4c0ff', 16)}`
}

const icons = [
  'M-18-14H18V10H-6L-15 18V10H-18ZM-9-5H9M-9 2H2',
  'M9 9 19 19M-17-4A13 13 0 1 0 9-4A13 13 0 1 0-17-4ZM-9-4H1M-4-9V1',
  'M-17-10-12-5-4-15M2-10H17M-17 5-12 10-4 0M2 5H17M2 15H12',
  'M-17-3-4-16M-17-3-4 10M-17-3H5Q17-3 17 9V16',
]

function consultation(zh) {
  const steps = zh
    ? [['提出问题', '主模型提供简报'], ['独立查证', '按需使用只读工具'], ['综合证据', '评估发现与风险'], ['返回建议', '交由主模型判断']]
    : [['Ask', 'Send a brief'], ['Investigate', 'Check files as needed'], ['Synthesize', 'Weigh the evidence'], ['Advise', 'Return the advice']]
  return `    <rect width="958" height="202" x="1" y="1" rx="18" fill="#f5f7ff" stroke="#d6def3" stroke-width="2"/>
    ${steps.map(([name, detail], i) => {
      const color = i === 0 || i === 3 ? '#2659a8' : '#6741af'
      return `<g transform="translate(${120 + i * 240} 0)">
      ${i < 3 ? '<path d="M54 60H186m-8-7 8 7-8 7" stroke="#8293b8" stroke-width="2" fill="none"/>' : ''}
      <circle cy="60" r="34" fill="${color}" fill-opacity=".09"/>
      <path transform="translate(0 60)" d="${icons[i]}" stroke="${color}" stroke-width="2.6" fill="none"/>
      ${label(0, 133, name, '#17284d', 23, 700)}
      ${label(0, 165, detail, '#425679', 17)}
    </g>`
    }).join('\n    ')}`
}

for (const language of ['en', 'zh-CN']) {
  const zh = language === 'zh-CN'
  diagram('overview', language, 284, zh ? '主模型与只读顾问的协作' : 'How the primary model consults the advisor', overview(zh))
  diagram('consultation', language, 204, zh ? '咨询流程' : 'Consultation workflow', consultation(zh))
}
