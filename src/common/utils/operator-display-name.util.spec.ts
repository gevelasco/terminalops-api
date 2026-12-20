import {
  formatOperatorFirstGivenNameAndPaternalSurname,
  resolveOperatorTableLabel,
} from './operator-display-name.util';

describe('operator-display-name.util', () => {
  it('prefers alias over shortened legal name', () => {
    expect(
      resolveOperatorTableLabel({
        alias: 'JI',
        name: 'Julio Ismael Flores Leal',
      }),
    ).toBe('JI');
  });

  it('shortens four-part names to first given + paternal surname', () => {
    expect(
      formatOperatorFirstGivenNameAndPaternalSurname(
        'Julio Ismael Flores Leal',
      ),
    ).toBe('Julio Flores');
  });

  it('uses first two tokens for three-part names', () => {
    expect(formatOperatorFirstGivenNameAndPaternalSurname('Juan Pérez López')).toBe(
      'Juan Pérez',
    );
  });
});