// Interpret a raw SF parking-regulation row for the owner, applying the Area S
// residential permit exemption (RPP holders are exempt from the time limit).

export const USER_PERMIT_AREA = process.env.USER_PERMIT_AREA || 'S';

// reg row fields: regulation, hrlimit, rpparea1, exceptions, days, hours.
export function interpret(reg, permitArea = USER_PERMIT_AREA) {
  if (!reg) return null;
  const hours = reg.hrlimit != null && reg.hrlimit !== '' ? Number(reg.hrlimit) : null;
  const area = reg.rpparea1 || null;
  const hasLimit = hours != null && hours > 0;
  const exemptText = /exempt/i.test(reg.exceptions || '');
  // The limit binds me only if I don't hold the permit area that's exempt here.
  const exemptByPermit = hasLimit && area === permitArea && exemptText;
  return {
    regulation: reg.regulation || null,
    hours,
    permitArea: area,
    appliesToMe: hasLimit && !exemptByPermit,
    days: reg.days || null,
    hoursText: reg.hours || null,
  };
}
