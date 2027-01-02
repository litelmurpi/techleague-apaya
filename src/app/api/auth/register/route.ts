import { handlers } from "@/server/handlers";

export function POST(request: Request) {
  return handlers.authRegister(request);
}
