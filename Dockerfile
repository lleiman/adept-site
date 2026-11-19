# Runs the site on any host that takes a container — the app is portable,
# only DATA_DIR has to point at a mounted volume.
#
#   docker build -t adept-site .
#   docker run -p 3000:3000 -v adept-data:/data \
#     -e DATA_DIR=/data -e ADMIN_PASSWORD=... adept-site
#
# On first start with an empty volume the server seeds it from the files
# baked into the image (see seedDataDir in server.js), so the site comes up
# with content instead of blank.

FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

CMD ["node", "server.js"]
