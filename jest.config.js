module.exports = {
    "roots": [
        "<rootDir>"
    ],
    "transform": {
        "^.+\\.jsx?$": "babel-jest",
        "^.+\.tsx?$": ["ts-jest", { tsconfig: "tsconfig.spec.json" }]
    },
    "transformIgnorePatterns": [
        "node_modules/(?!(@matchlighter)/)"
    ],
}