/** `GET /api/staff`. `id` of a member is the membership, so removing it ends the access to this outlet only. */
export type StaffMember = { id: string; name: string; email: string };
export type StaffInvite = { id: string; name: string; expiresAt: string };
export type StaffList = { items: StaffMember[]; invites: StaffInvite[] };
