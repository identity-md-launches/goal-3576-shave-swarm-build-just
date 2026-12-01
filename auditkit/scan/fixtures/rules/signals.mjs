export default [
  {
    id: 'signals/review',
    title: 'Review marker',
    severity: 'medium',
    languages: ['solidity'],
    pattern: /REVIEW/u,
    advice: 'Review the marked line.',
  },
  {
    id: 'signals/note',
    title: 'Note marker',
    severity: 'info',
    languages: ['*'],
    pattern: /NOTE/u,
    advice: 'Read the note.',
  },
];
