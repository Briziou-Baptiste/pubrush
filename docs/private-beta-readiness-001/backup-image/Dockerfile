FROM postgres@sha256:df7bca0066e6f60cc3dd32faa70caddec20e2c22b58932f79498e5704b23854a
RUN apk add --no-cache ca-certificates curl \
  && curl -fsSL "https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz" \
     | tar -xz -C /usr/local/bin --strip-components=1 age/age \
  && chmod 755 /usr/local/bin/age \
  && age --version
RUN adduser -D -u 10001 backup
USER backup
