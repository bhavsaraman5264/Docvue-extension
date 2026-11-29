/**
 * Password formats of Indian documents, ported from the app's PasswordRules.kt.
 * Sources:
 *   Aadhaar: UIDAI's format (as listed by ClearTax and TaxGuru).
 *   Income Tax, Form 16, 26AS: taxguru.in/income-tax/password-formats-income-tax-tds-related-documents.html
 *   Bank: every bank differs and sources disagree, so these are attempts, not facts.
 *
 * This is not brute force: candidates come only from the user's own details and there are at most eight.
 */
export type DocKind = 'aadhaar' | 'income-tax' | 'form16' | 'form26as' | 'bank' | 'other';

/** Only what the user typed. Never saved or logged. */
export interface UnlockDetails {
  name: string;
  birthYear: string;
  birthDate: string;
  pan: string;
  mobile: string;
}

export const EMPTY_DETAILS: UnlockDetails = { name: '', birthYear: '', birthDate: '', pan: '', mobile: '' };

const NAME_LETTERS = 4;
const PAN_PREFIX = 5;
const MAX_CANDIDATES = 8;
const DDMM = 4;
const YEAR_START = 4;
const MOBILE_TAIL = 5;
const MOBILE_SHORT_TAIL = 4;
const YEAR_SHORT_START = 6;

const digits = (value: string) => value.replace(/\D/g, '');

export function passwordCandidates(kind: DocKind, details: UnlockDetails): string[] {
  const dob = digits(details.birthDate);
  const pan = details.pan.trim();
  let list: string[];
  switch (kind) {
    case 'aadhaar':
      list = aadhaar(details);
      break;
    case 'income-tax':
      list = pan && dob ? [pan.toLowerCase() + dob] : [];
      break;
    case 'form16':
      list = pan && dob ? [pan.slice(0, PAN_PREFIX).toUpperCase() + dob] : [];
      break;
    case 'form26as':
      list = dob ? [dob] : [];
      break;
    case 'bank':
      list = bank(details, dob);
      break;
    default:
      list = [];
  }
  return [...new Set(list)].slice(0, MAX_CANDIDATES);
}

/** First four letters of the name in capitals, then the birth year. With and without spaces. */
function aadhaar(details: UnlockDetails): string[] {
  const year = digits(details.birthYear);
  const name = details.name.trim().toUpperCase();
  if (!name || !year) return [];
  const noSpaces = name.replace(/\s/g, '');
  return [noSpaces.slice(0, NAME_LETTERS) + year, name.slice(0, NAME_LETTERS) + year];
}

function bank(details: UnlockDetails, dob: string): string[] {
  const name = details.name.trim().replace(/\s/g, '').slice(0, NAME_LETTERS);
  const mobile = digits(details.mobile);
  const result: string[] = [];
  if (dob) result.push(dob);
  if (name && dob) {
    result.push(name.toUpperCase() + dob.slice(0, DDMM), name.toUpperCase() + dob, name.toLowerCase() + dob.slice(0, DDMM), name.toLowerCase() + dob);
  }
  if (mobile && dob) {
    result.push(
      mobile.slice(-MOBILE_TAIL) + dob.slice(0, DDMM) + dob.slice(YEAR_SHORT_START),
      mobile.slice(-MOBILE_SHORT_TAIL) + dob.slice(0, DDMM),
      mobile.slice(-MOBILE_SHORT_TAIL) + dob.slice(YEAR_START),
    );
  }
  return result;
}

const AADHAAR = ['aadhaar', 'aadhar', 'uidai'];
const FORM16 = ['form16', 'form-16', 'form 16', 'form_16', '16a'];
const FORM26 = ['26as', '26-as', '26 as'];
const INCOME = ['itr', 'ais', 'tis', 'epan', 'e-pan', 'e_pan', 'intimation', '143(1)'];
const BANK = ['statement', 'bank', 'sbi', 'hdfc', 'icici', 'axis', 'kotak', 'pnb', 'account'];

/** A guess from the file name. The user can change it with a chip if it is wrong. */
export function guessDocKind(fileName: string): DocKind {
  const name = fileName.toLowerCase();
  if (AADHAAR.some((word) => name.includes(word))) return 'aadhaar';
  if (FORM26.some((word) => name.includes(word))) return 'form26as';
  if (FORM16.some((word) => name.includes(word))) return 'form16';
  if (INCOME.some((word) => name.includes(word))) return 'income-tax';
  if (BANK.some((word) => name.includes(word))) return 'bank';
  return 'other';
}

/** Which detail boxes each kind needs. */
export function fieldsFor(kind: DocKind): Array<keyof UnlockDetails> {
  switch (kind) {
    case 'aadhaar':
      return ['name', 'birthYear'];
    case 'income-tax':
    case 'form16':
      return ['pan', 'birthDate'];
    case 'form26as':
      return ['birthDate'];
    case 'bank':
      return ['name', 'birthDate', 'mobile'];
    default:
      return [];
  }
}
