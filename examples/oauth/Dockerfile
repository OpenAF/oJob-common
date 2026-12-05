FROM openaf/ojobrt:edge-t8
WORKDIR /job
COPY openaf.jar /job/openaf.jar
COPY oJobHTTPd.yaml oJobMCP.yaml server.yaml /job/
EXPOSE 17878
ENTRYPOINT ["/openaf/jre/bin/java", "--enable-native-access=ALL-UNNAMED", "-jar", "/job/openaf.jar", "--ojob", "-e", "/job/server.yaml"]
