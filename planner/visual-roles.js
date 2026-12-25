// Survey faces on a dark viewport, ordered as side, top and outline.
// The same role names identify the strokes on a white field sheet.
export const surveyColors = {
  upper: ['#325688', '#5391d3', '#a4daff'],
  lower: ['#1b6263', '#389c98', '#8aede2'],
  roi: ['#d99338', '#f5b24f', '#ffd084'],
  exclusion: ['#cb586b', '#dc6c75', '#ffa3a8'],
  part: ['#344e65', '#6f889a', '#a7bac6']
};

// Use explicit inks for standalone SVG, PNG and print, including offline
// viewers with no access to the workspace styles. Part ink is user-selected.
export const sheetColors = {
  paper: '#ffffff', ink: '#162c44', muted: '#455c72', line: '#b6c6ce', grid: '#e6edf0',
  upper: '#285e9c', lower: '#126a64', roi: '#976020', exclusion: '#a53b52', cut: '#a2365e',
  fill: {
    upper: '#cbdff4', lower: '#c5e6dd', roi: '#fae8b6', exclusion: '#f7d4d9', part: '#dfe8ed'
  }
};
