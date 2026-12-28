import { handlers } from "@/server/handlers";

export const POST = (request: Request) => handlers.inboxSeen(request);
