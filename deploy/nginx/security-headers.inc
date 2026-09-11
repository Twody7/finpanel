# Security headers for every response served by this nginx. The API sets the same headers
# itself (backend/src/finpanel/core/security.py - a test keeps the CSP identical); the /api/
# location hides the upstream copies so each header appears once. Included at server level
# and again in every location that declares its own add_header, because nginx replaces the
# whole inherited add_header set as soon as a location adds one of its own.
add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" always;
add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;
add_header X-Content-Type-Options nosniff always;
add_header Referrer-Policy no-referrer always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()" always;
add_header Cross-Origin-Opener-Policy same-origin always;
add_header Cross-Origin-Resource-Policy same-origin always;
