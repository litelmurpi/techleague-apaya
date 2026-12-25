import { handlers } from "@/server/handlers";

export const GET = (request: Request) => handlers.inboxList(request);
