ARG OSRM_IMAGE=ghcr.io/project-osrm/osrm-backend@sha256:e1929ae2818226284d7ef007329098a30851c11528ab3712bc9c8d68da78278b
FROM ${OSRM_IMAGE} AS preprocess
ARG OSRM_MAP_URL=https://download.geofabrik.de/south-america/brazil/centro-oeste-latest.osm.pbf
WORKDIR /map
ADD ${OSRM_MAP_URL} /map/mato-grosso.osm.pbf
RUN osrm-extract -p /opt/car.lua /map/mato-grosso.osm.pbf \
    && osrm-partition /map/mato-grosso.osrm \
    && osrm-customize /map/mato-grosso.osrm

FROM ${OSRM_IMAGE}
COPY --from=preprocess /map/*.osrm* /map/
EXPOSE 5000
CMD ["osrm-routed", "--algorithm", "mld", "/map/mato-grosso.osrm"]
