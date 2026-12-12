# Static hosting for Imperial Diary. No build step: nginx just serves the files.
FROM nginx:1.27-alpine
COPY index.html app.js styles.css sw.js manifest.webmanifest /usr/share/nginx/html/
COPY icons /usr/share/nginx/html/icons
# Never cache the service worker, so updates reach phones.
RUN printf 'server {\n  listen 80;\n  root /usr/share/nginx/html;\n  location = /sw.js { add_header Cache-Control "no-cache"; }\n  location / { try_files $uri /index.html; }\n}\n' > /etc/nginx/conf.d/default.conf
EXPOSE 80
