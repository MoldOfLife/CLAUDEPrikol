/**
 * The e-mail subjects the after-hours team meets, by the life of a load. One book for two readers: the AI gets it in its
 * prompt (gemini.mjs) and the tests check that the rules in listcore.mjs find every one of them whole.
 * To teach the site a new kind of subject, add a line here and run the tests. This file is in git: numbers and names
 * must be made up, never from a real load.
 */
const OURS = 'Load 70000008 // Order S100008 // Truck 400008 Doe, John Paul';

export const SUBJECT_BOOK = {
  'booking and rate confirmation': [
    'Load Tender / Booking Confirmation - Order #S100008 - Best Carrier LLC',
    'Echo Global Logistics - Load #70000008 - Rate Confirmation',
    'REVISED Rate Con // Load #70000008 // Order #S100008 (Updated Rate / Appt)',
    'Carrier Setup / COI & W9 Request - Best Carrier LLC',
  ],
  'driver, truck and tracking': [
    `${OURS} // Driver Info`,
    'MacroPoint Tracking Invite - Load #70000008 // Order #S100008',
    'FourKites / Project44 Alert: Driver Not Tracking - Load #70000008',
    'Pickup Number & Appointment Confirmation // Load #70000008',
  ],
  'a broker asks for an update': [
    'Status Update Request // Load #70000008 // Order #S100008',
    'URGENT: ETA / Check Call Needed - Load #70000008 (Pickup Today)',
    'Afterhours Update Request - Load 70000008 // Order S100008',
    `${OURS} // Any update?`,
  ],
  'at the shipper': [
    `${OURS} // Arrived at Shipper`,
    `${OURS} // Checked In / Waiting for Door`,
    `${OURS} // Loaded & Rolling`,
    `${OURS} // Load Status Update`,
  ],
  'on the way': [
    `${OURS} // In-Transit Update`,
    `${OURS} // Late ETA / Delay Notice`,
    'Delivery Reschedule Request // Load #70000008 // Order #S100008',
    'Order P100008 // Truck 408 // Roe Poe, Richard // Trailer W10008 (Loaded) // Flat tire // Springfield, IL',
  ],
  'at the receiver and POD': [
    `${OURS} // Arrived at Receiver`,
    `${OURS} // Empty & POD Attached`,
    'Missing / Unclear POD Copy - Load #70000008 // Order #S100008',
  ],
  'extra pay, cancellations, claims': [
    `${OURS} // Detention Request`,
    `${OURS} // Lumper Receipt & Reimbursement`,
    `${OURS} // Layover Approval`,
    `${OURS} // TONU Request`,
    'CANCELLED LOAD - Load #70000008 // Order #S100008',
    'OS&D / Damaged Freight Alert - Load #70000008 // Order #S100008',
  ],
  'invoices and payment': [
    'Invoice #10008 // Load 70000008 // Order S100008 // Best Carrier LLC',
    'Payment Remittance / Short Pay Notice - Load #70000008',
  ],
};
export const BOOK_TEXT = Object.entries(SUBJECT_BOOK).map(([about, l]) => `${about}:\n${l.map((s) => `  ${s}`).join('\n')}`).join('\n');
