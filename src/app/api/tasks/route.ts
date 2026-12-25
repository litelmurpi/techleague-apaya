import { handlers } from "@/server/handlers";

export const GET = (request: Request) => handlers.tasksList(request);
export const POST = (request: Request) => handlers.taskCreate(request);
