# @websitekit/runner as an image: `websitekit-run watch`, a pass now and every 15 minutes.
#
# Configure it with the WEBSITEKIT_ variables (the runner's README), or put a websitekit-run.json in
# /data. Receipts are kept in /data/websitekit-run: they are the runner's memory, so mount /data on
# a volume or it forgets what it said whenever the container is replaced.
#
#   docker run -d -v websitekit:/data -e WEBSITEKIT_CHAIN_ID=4663 -e WEBSITEKIT_BOT=1 … IMAGE
#
# Built from the package on npm, at the version given: the image runs exactly what npm installs.
FROM node:22-slim

ARG VERSION
RUN test -n "$VERSION" || (echo "build with --build-arg VERSION=<the runner's version>" && exit 1)
RUN npm install --global --omit=dev "@websitekit/runner@${VERSION}" && npm cache clean --force

# Not root. A host whose volumes mount as root (Railway) needs RAILWAY_RUN_UID=0 to write to one.
RUN mkdir -p /data && chown node:node /data
USER node
WORKDIR /data

ENTRYPOINT ["websitekit-run"]
CMD ["watch"]
