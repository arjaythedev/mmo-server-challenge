FROM ubuntu:24.04
COPY install.sh /tmp/install.sh
RUN bash /tmp/install.sh && rm /tmp/install.sh
RUN apt-get install -y nodejs iproute2 procps util-linux git \
    && useradd -m entrant \
    && mkdir -p /target /home/entrant/.cargo \
    && chown entrant:entrant /target /home/entrant/.cargo
