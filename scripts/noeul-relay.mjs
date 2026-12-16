// Expose only /v1/noeul through a TLS reverse proxy with request rate/size limits.
import { createNoeulRelay } from '../server/payments/noeul-relay.js';
createNoeulRelay(process.env).listen(Number(process.env.PORT || 4082), '127.0.0.1');
