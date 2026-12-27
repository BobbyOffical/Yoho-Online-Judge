FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV YOHO_DATA=/data
COPY package.json ./
COPY src ./src
COPY web ./web
RUN mkdir -p /data && chown -R node:node /app /data
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
