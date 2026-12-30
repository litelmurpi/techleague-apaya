import { handlers } from "@/server/handlers";

export const maxDuration = 60;

export function GET(request: Request) {
  return handlers.cronDispatch(request);
}
